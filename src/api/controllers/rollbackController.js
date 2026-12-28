'use strict';

const { randomUUID } = require('node:crypto');
const { Op } = require('sequelize');
const defaultModels = require('../models');
const { isUniqueConstraintError } = require('../utils/auth');
const {
  OPERATION_TYPES,
  DEPLOYMENT_STATUSES,
  IN_PROGRESS_STATUSES,
  DATABASE_ROLLBACK_WARNING,
  isValidUuid,
  isValidIdempotencyKey,
  isValidExactImageRef,
  buildContainerName,
  detectSchemaIncompatibility,
  isSameEffectiveVersion,
  serializeDeployment,
} = require('../utils/rollback');

async function runInTransaction(sequelize, work) {
  if (sequelize && typeof sequelize.transaction === 'function') {
    return sequelize.transaction(work);
  }
  return work(null);
}

function createRollbackController(models = defaultModels) {
  const { Application, Deployment, sequelize } = models;

  async function findOwnedApplication(applicationId, userId, transaction = null) {
    if (!isValidUuid(applicationId)) return null;
    const options = {
      where: { id: applicationId, userId },
    };
    if (transaction) {
      options.transaction = transaction;
      if (transaction.LOCK?.UPDATE) {
        options.lock = transaction.LOCK.UPDATE;
      }
    }
    return Application.findOne(options);
  }

  return {
    async listDeployments(req, res) {
      const application = await findOwnedApplication(req.params.id, req.user.id);
      if (!application) {
        return res.status(404).json({ error: 'Aplicação não encontrada.' });
      }

      const deployments = await Deployment.findAll({
        where: { applicationId: application.id },
        order: [['createdAt', 'DESC']],
      });

      const activeDeployment =
        deployments.find((item) => item.id === application.activeDeploymentId) || null;
      const inProgressOperation =
        deployments.find(
          (item) =>
            item.id === application.activeOperationId ||
            IN_PROGRESS_STATUSES.includes(item.status),
        ) || null;
      const hasActiveOperation = Boolean(inProgressOperation);

      const serialized = deployments.map((item) =>
        serializeDeployment(item, {
          activeDeployment,
          allDeployments: deployments,
          hasActiveOperation,
        }),
      );

      return res.json({
        application: {
          id: application.id,
          name: application.name,
          repositoryUrl: application.repositoryUrl,
          deploymentBranch: application.deploymentBranch,
          deploymentPort: application.deploymentPort,
          publicPort: application.publicPort ?? null,
          activeDeploymentId: application.activeDeploymentId ?? null,
          activeOperationId: application.activeOperationId ?? null,
          hasActiveOperation,
        },
        activeDeployment: activeDeployment
          ? serialized.find((item) => item.id === activeDeployment.id) || null
          : null,
        activeOperation: inProgressOperation
          ? serialized.find((item) => item.id === inProgressOperation.id) || null
          : null,
        databaseWarning: DATABASE_ROLLBACK_WARNING,
        deployments: serialized,
      });
    },

    async showDeployment(req, res) {
      const application = await findOwnedApplication(req.params.id, req.user.id);
      if (!application) {
        return res.status(404).json({ error: 'Aplicação não encontrada.' });
      }
      if (!isValidUuid(req.params.deploymentId)) {
        return res.status(404).json({ error: 'Versão de deploy não encontrada.' });
      }

      const deployments = await Deployment.findAll({
        where: { applicationId: application.id },
        order: [['createdAt', 'DESC']],
      });
      const deployment = deployments.find((item) => item.id === req.params.deploymentId);
      if (!deployment) {
        return res.status(404).json({ error: 'Versão de deploy não encontrada.' });
      }

      const activeDeployment =
        deployments.find((item) => item.id === application.activeDeploymentId) || null;
      const hasActiveOperation = deployments.some(
        (item) =>
          item.id === application.activeOperationId ||
          IN_PROGRESS_STATUSES.includes(item.status),
      );

      return res.json({
        deployment: serializeDeployment(deployment, {
          activeDeployment,
          allDeployments: deployments,
          hasActiveOperation,
        }),
      });
    },

    async requestRollback(req, res) {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const targetDeploymentId =
        typeof body.targetDeploymentId === 'string' ? body.targetDeploymentId.trim() : '';
      const confirmed = body.confirmed === true;
      const databaseWarningAcknowledged = body.databaseWarningAcknowledged === true;
      const databaseRecoveryAcknowledged = body.databaseRecoveryAcknowledged === true;
      const recoveryProcedure =
        typeof body.recoveryProcedure === 'string' ? body.recoveryProcedure.trim() : '';

      const rawIdempotencyKey =
        (typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key'].trim()) ||
        (typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()) ||
        null;

      if (!isValidUuid(targetDeploymentId)) {
        return res.status(400).json({
          code: 'INVALID_TARGET_DEPLOYMENT',
          error: 'Informe uma versão de destino válida para o rollback.',
        });
      }

      if (!confirmed) {
        return res.status(400).json({
          code: 'CONFIRMATION_REQUIRED',
          error: 'A confirmação explícita é obrigatória antes de iniciar o rollback.',
        });
      }

      if (!databaseWarningAcknowledged) {
        return res.status(400).json({
          code: 'DATABASE_WARNING_REQUIRED',
          error: 'Confirme ciência de que o rollback não reverte migrações ou dados do banco.',
          databaseWarning: DATABASE_ROLLBACK_WARNING,
        });
      }

      if (rawIdempotencyKey !== null && !isValidIdempotencyKey(rawIdempotencyKey)) {
        return res.status(400).json({
          code: 'INVALID_IDEMPOTENCY_KEY',
          error: 'Chave de idempotência inválida.',
        });
      }

      if (recoveryProcedure.length > 500) {
        return res.status(400).json({
          code: 'INVALID_RECOVERY_PROCEDURE',
          error: 'O procedimento de recuperação deve ter no máximo 500 caracteres.',
        });
      }

      try {
        const result = await runInTransaction(sequelize, async (transaction) => {
          const application = await findOwnedApplication(req.params.id, req.user.id, transaction);
          if (!application) {
            return { status: 404, body: { code: 'APPLICATION_NOT_FOUND', error: 'Aplicação não encontrada.' } };
          }

          const allDeployments = await Deployment.findAll({
            where: { applicationId: application.id },
            order: [['createdAt', 'DESC']],
            ...(transaction ? { transaction } : {}),
          });

          if (rawIdempotencyKey) {
            const existingByKey = allDeployments.find(
              (item) => item.idempotencyKey === rawIdempotencyKey,
            );
            if (existingByKey) {
              if (existingByKey.sourceDeploymentId !== targetDeploymentId) {
                return {
                  status: 409,
                  body: {
                    code: 'IDEMPOTENCY_KEY_REUSED',
                    error: 'Esta chave de idempotência já foi usada para outra versão de destino.',
                  },
                };
              }
              const activeDeployment =
                allDeployments.find((item) => item.id === application.activeDeploymentId) || null;
              return {
                status: 200,
                body: {
                  replayed: true,
                  message: 'Solicitação de rollback já registrada anteriormente.',
                  deployment: serializeDeployment(existingByKey, {
                    activeDeployment,
                    allDeployments,
                    hasActiveOperation: IN_PROGRESS_STATUSES.includes(existingByKey.status),
                  }),
                },
              };
            }
          }

          const targetDeployment = allDeployments.find((item) => item.id === targetDeploymentId);
          if (!targetDeployment) {
            return {
              status: 404,
              body: {
                code: 'DEPLOYMENT_NOT_FOUND',
                error: 'Versão de destino não encontrada nesta aplicação.',
              },
            };
          }

          if (targetDeployment.status !== DEPLOYMENT_STATUSES.SUCCEEDED) {
            return {
              status: 409,
              body: {
                code: 'VERSION_NOT_ELIGIBLE',
                error: 'Apenas versões concluídas com sucesso podem ser selecionadas para rollback.',
              },
            };
          }

          if (targetDeployment.imageDigest === 'pruned') return { status: 409, body: { error: 'Imagem removida pela retenção.' } };

          const activeDeployment =
            allDeployments.find((item) => item.id === application.activeDeploymentId) || null;

          if (activeDeployment && isSameEffectiveVersion(targetDeployment, activeDeployment)) {
            return {
              status: 409,
              body: {
                code: 'ALREADY_ACTIVE',
                error: 'A versão selecionada já é a versão ativa desta aplicação.',
              },
            };
          }

          if (!isValidExactImageRef(targetDeployment.imageRef)) {
            return {
              status: 422,
              body: {
                code: 'IMAGE_REF_UNAVAILABLE',
                error: 'A versão selecionada não possui referência exata de imagem (ID ou digest) para rollback.',
              },
            };
          }

          const schemaCheck = detectSchemaIncompatibility(
            targetDeployment,
            allDeployments,
            application.activeDeploymentId,
          );
          if (schemaCheck.incompatible) {
            if (!databaseRecoveryAcknowledged || recoveryProcedure.length < 10) {
              return {
                status: 409,
                body: {
                  code: 'SCHEMA_INCOMPATIBLE',
                  error:
                    'Foi detectada incompatibilidade de schema de banco de dados. Documente o procedimento explícito de recuperação e confirme para prosseguir.',
                  reasons: schemaCheck.reasons,
                  databaseWarning: DATABASE_ROLLBACK_WARNING,
                },
              };
            }
          }

          const existingInFlight = allDeployments.find(
            (item) =>
              item.id === application.activeOperationId ||
              IN_PROGRESS_STATUSES.includes(item.status),
          );
          if (existingInFlight && IN_PROGRESS_STATUSES.includes(existingInFlight.status)) {
            return {
              status: 409,
              body: {
                code: 'OPERATION_IN_PROGRESS',
                error: 'Já existe um deploy ou rollback em andamento para esta aplicação.',
                activeOperationId: existingInFlight.id,
              },
            };
          }

          const operationId = randomUUID();
          const containerName = buildContainerName(application.id, operationId);
          const initialLogLines = [
            `[${new Date().toISOString()}] Rollback solicitado para a versão ${targetDeployment.id} (commit ${targetDeployment.commitSha.slice(0, 7)}).`,
            `[${new Date().toISOString()}] Aguardando execução pelo worker dedicado.`,
          ];
          if (schemaCheck.incompatible) {
            initialLogLines.push(
              `[${new Date().toISOString()}] Aviso de schema incompatível reconhecido explicitamente pelo operador.`,
            );
          }

          const operation = await Deployment.create(
            {
              id: operationId,
              applicationId: application.id,
              operationType: OPERATION_TYPES.ROLLBACK,
              sourceDeploymentId: targetDeployment.id,
              previousActiveDeploymentId: application.activeDeploymentId ?? null,
              requestedByUserId: req.user.id,
              branch: targetDeployment.branch,
              commitSha: targetDeployment.commitSha,
              imageTag: targetDeployment.imageTag,
              imageRef: targetDeployment.imageRef,
              imageDigest: targetDeployment.imageDigest ?? null,
              containerName,
              containerId: null,
              status: DEPLOYMENT_STATUSES.QUEUED,
              runtimeConfig:
                typeof targetDeployment.runtimeConfig === 'string'
                  ? targetDeployment.runtimeConfig
                  : JSON.stringify(targetDeployment.runtimeConfig || {}),
              configSecretRef: targetDeployment.configSecretRef ?? null,
              schemaVersion: targetDeployment.schemaVersion ?? null,
              schemaCompatibility: targetDeployment.schemaCompatibility,
              schemaNotes: targetDeployment.schemaNotes ?? null,
              recoveryProcedure: schemaCheck.incompatible ? recoveryProcedure : null,
              idempotencyKey: rawIdempotencyKey,
              errorCode: null,
              errorMessage: null,
              logs: initialLogLines.join('\n'),
              workerId: null,
              leaseExpiresAt: null,
              startedAt: null,
              finishedAt: null,
            },
            transaction ? { transaction } : undefined,
          );

          await application.update(
            { activeOperationId: operation.id },
            transaction ? { transaction } : undefined,
          );

          return {
            status: 202,
            body: {
              replayed: false,
              message: 'Rollback registrado na fila para execução pelo worker.',
              deployment: serializeDeployment(operation, {
                activeDeployment,
                allDeployments: [operation, ...allDeployments],
                hasActiveOperation: true,
              }),
            },
          };
        });

        return res.status(result.status).json(result.body);
      } catch (error) {
        if (rawIdempotencyKey && isUniqueConstraintError(error)) {
          const existing = await Deployment.findOne({
            where: {
              applicationId: req.params.id,
              idempotencyKey: rawIdempotencyKey,
            },
          });
          if (existing) {
            if (existing.sourceDeploymentId !== targetDeploymentId) {
              return res.status(409).json({
                code: 'IDEMPOTENCY_KEY_REUSED',
                error: 'Esta chave de idempotência já foi usada para outra versão de destino.',
              });
            }
            return res.status(200).json({
              replayed: true,
              message: 'Solicitação de rollback já registrada anteriormente.',
              deployment: serializeDeployment(existing, {
                hasActiveOperation: IN_PROGRESS_STATUSES.includes(existing.status),
              }),
            });
          }
        }
        throw error;
      }
    },
  };
}

const defaultController = createRollbackController();

module.exports = Object.assign(defaultController, { createRollbackController });
