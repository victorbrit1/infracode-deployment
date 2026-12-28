'use strict';

const os = require('node:os');
const { Op } = require('sequelize');
const {
  OPERATION_TYPES,
  DEPLOYMENT_STATUSES,
  IN_PROGRESS_STATUSES,
  TERMINAL_STATUSES,
  DOCKER_LABELS,
  buildDockerLabels,
  parseRuntimeConfig,
  decryptConfigPayload,
  redactSecrets,
} = require('../api/utils/rollback');
const { waitForContainerHealthy } = require('./healthcheck');
const { createWorkerError } = require('./dockerClient');

const ACTIVE_EXECUTION_STATUSES = Object.freeze([
  DEPLOYMENT_STATUSES.RUNNING,
  DEPLOYMENT_STATUSES.VERIFYING,
  DEPLOYMENT_STATUSES.SWITCHING,
]);

async function runInTransaction(sequelize, work) {
  if (sequelize && typeof sequelize.transaction === 'function') {
    return sequelize.transaction(work);
  }
  return work(null);
}

function appendLog(currentLogs, message, secretValues = [], now = new Date()) {
  const line = `[${now.toISOString()}] ${redactSecrets(message, secretValues)}`;
  return currentLogs ? `${currentLogs}\n${line}` : line;
}

function createRollbackExecutor({
  models,
  dockerClient,
  proxyAdapter,
  configKey = process.env.INFRACODE_CONFIG_KEY || '',
  workerId = `worker-${os.hostname()}-${process.pid}`,
  leaseMs = Number(process.env.INFRACODE_WORKER_LEASE_MS || 60000),
  retainVersions = Math.max(1, Number(process.env.INFRACODE_RETAIN_VERSIONS || 3)),
  healthcheckOptions = {},
  fetchImpl = globalThis.fetch,
  nowImpl = () => Date.now(),
  sleepImpl,
  prepareDeployment,
  cleanupBuild = async () => {},
  mysqlService,
} = {}) {
  const { Application, Deployment, DeploymentConfig, sequelize } = models;

  async function appendOperationLog(operation, message, secretValues = [], extraFields = {}) {
    const now = new Date(nowImpl());
    const nextLogs = appendLog(operation.logs || '', message, secretValues, now);
    await operation.update({
      logs: nextLogs,
      ...extraFields,
    });
  }

  async function failOperation({ operation, application, errorCode, errorMessage, secretValues = [] }) {
    const safeMessage = redactSecrets(errorMessage || 'Falha ao executar rollback.', secretValues).slice(0, 500);
    const now = new Date(nowImpl());

    await runInTransaction(sequelize, async (transaction) => {
      const txOpt = transaction ? { transaction } : undefined;
      const nextLogs = appendLog(
        operation.logs || '',
        `Operação falhou [${errorCode}]: ${safeMessage}`,
        secretValues,
        now,
      );
      await operation.update(
        {
          status: DEPLOYMENT_STATUSES.FAILED,
          errorCode,
          errorMessage: safeMessage,
          logs: nextLogs,
          leaseExpiresAt: null,
          finishedAt: now,
        },
        txOpt,
      );

      // Instâncias Sequelize podem reter alterações locais de uma transação revertida.
      const currentApplication = application && await Application.findOne({
        where: { id: application.id },
        ...(transaction ? { transaction, lock: transaction.LOCK?.UPDATE } : {}),
      });
      if (currentApplication?.activeOperationId === operation.id) {
        await currentApplication.update({ activeOperationId: null }, txOpt);
      }
    });
  }

  async function deferReconciliation(operation, message, secretValues = []) {
    const safeMessage = redactSecrets(message, secretValues).slice(0, 500);
    const fields = {
      status: DEPLOYMENT_STATUSES.SWITCHING,
      errorCode: 'STATE_RECONCILIATION_REQUIRED',
      errorMessage: safeMessage,
      leaseExpiresAt: new Date(nowImpl() + leaseMs),
      finishedAt: null,
    };
    // Não devolve sucesso usando uma instância alterada por um COMMIT que falhou.
    Object.assign(operation, fields);
    try {
      await appendOperationLog(operation, `Reconciliação pendente: ${safeMessage}`, secretValues, fields);
    } catch {
      // O estado SWITCHING já foi gravado antes da troca do proxy.
      console.error('[infracode-worker] Reconciliação pendente:', safeMessage);
    }
    return operation;
  }

  async function safeCleanupNewContainer(containerRef, applicationId, deploymentId) {
    if (!containerRef) return;
    try {
      await dockerClient.stopContainer(containerRef, applicationId, {
        expectedDeploymentId: deploymentId,
      });
    } catch {
      // Melhor esforço; remoção abaixo garante limpeza caso o container não esteja rodando.
    }
    try {
      await dockerClient.removeContainer(containerRef, applicationId, {
        expectedDeploymentId: deploymentId,
      });
    } catch {
      // Não sobrescreve o erro principal da operação.
    }
  }

  async function applyRetentionPolicy({ application, activeDeploymentId, previousActiveDeployment, operation, secretValues }) {
    const allDeployments = await Deployment.findAll({
      where: { applicationId: application.id },
      order: [['createdAt', 'DESC']],
    });

    const protectedDeploymentIds = new Set([activeDeploymentId]);
    const protectedImageRefs = new Set();

    const succeededDeployments = allDeployments.filter(
      (item) => item.status === DEPLOYMENT_STATUSES.SUCCEEDED,
    );
    const retainedSucceeded = succeededDeployments.slice(0, retainVersions);

    for (const item of allDeployments) {
      if (item.id === activeDeploymentId || IN_PROGRESS_STATUSES.includes(item.status)) {
        protectedDeploymentIds.add(item.id);
        if (item.imageRef) protectedImageRefs.add(item.imageRef);
      }
    }
    for (const item of retainedSucceeded) {
      protectedDeploymentIds.add(item.id);
      if (item.imageRef) protectedImageRefs.add(item.imageRef);
    }

    // Desativa container anterior após confirmação de que a nova versão está atendendo.
    if (
      previousActiveDeployment &&
      previousActiveDeployment.id !== activeDeploymentId &&
      (previousActiveDeployment.containerId || previousActiveDeployment.containerName)
    ) {
      const prevRef = previousActiveDeployment.containerId || previousActiveDeployment.containerName;
      try {
        await dockerClient.stopContainer(prevRef, application.id, {
          expectedDeploymentId: previousActiveDeployment.id,
        });
        await appendOperationLog(
          operation,
          `Container anterior (${previousActiveDeployment.containerName || prevRef}) desativado com segurança.`,
          secretValues,
        );
      } catch (error) {
        await appendOperationLog(
          operation,
          `Aviso ao desativar container anterior: ${error.message}`,
          secretValues,
        );
      }
    }

    // Remove apenas containers parados de versões fora da política de retenção (nunca volumes).
    for (const item of allDeployments) {
      if (protectedDeploymentIds.has(item.id)) continue;
      if (!TERMINAL_STATUSES.includes(item.status)) continue;
      const containerRef = item.containerId || item.containerName;
      if (containerRef) {
        try {
          const info = await dockerClient.inspectContainer(containerRef);
          if (info && !info.running) {
            await dockerClient.removeContainer(containerRef, application.id, {
              expectedDeploymentId: item.id,
            });
          }
        } catch (error) {
          await appendOperationLog(
            operation,
            `Retenção ignorou container ${containerRef}: ${error.message}`,
            secretValues,
          );
        }
      }

      if (item.imageRef && !protectedImageRefs.has(item.imageRef) && typeof dockerClient.removeImage === 'function') {
        try {
          await dockerClient.removeImage(item.imageRef, application.id);
          await item.update({ imageDigest: 'pruned' });
        } catch {
          // Imagem pode estar em uso ou sem label de aplicação; nunca falha o rollback já ativo.
        }
      }
    }
  }

  async function resolveRuntimeSecrets(targetDeployment, applicationId) {
    if (!targetDeployment.configSecretRef) {
      if (parseRuntimeConfig(targetDeployment.runtimeConfig).envKeys.length) {
        throw createWorkerError('CONFIG_UNAVAILABLE', 'Snapshot obrigatório ausente.');
      }
      return { env: {}, secretValues: [] };
    }
    if (!DeploymentConfig) {
      throw createWorkerError('CONFIG_UNAVAILABLE', 'Repositório de configuração criptografada indisponível.');
    }

    const snapshot = await DeploymentConfig.findOne({
      where: {
        id: targetDeployment.configSecretRef,
        applicationId,
      },
    });
    if (!snapshot) {
      throw createWorkerError(
        'CONFIG_UNAVAILABLE',
        'A configuração criptografada da versão de destino não está disponível.',
      );
    }

    try {
      const env = decryptConfigPayload(snapshot.encryptedPayload, configKey, snapshot.checksum);
      for (const key of parseRuntimeConfig(targetDeployment.runtimeConfig).envKeys) {
        if (!Object.hasOwn(env, key)) throw new Error('Snapshot incompleto.');
      }
      const secretValues = Object.values(env).filter((val) => typeof val === 'string' && val.length >= 4);
      return { env, secretValues };
    } catch (error) {
      throw createWorkerError(
        'CONFIG_UNAVAILABLE',
        `Não foi possível recuperar a configuração da versão: ${error.message}`,
        error,
      );
    }
  }

  async function claimOperation(operationId) {
    return runInTransaction(sequelize, async (transaction) => {
      const txOpt = transaction ? { transaction } : undefined;
      const operation = await Deployment.findOne({
        where: { id: operationId },
        ...(transaction
          ? { transaction, ...(transaction.LOCK?.UPDATE ? { lock: transaction.LOCK.UPDATE } : {}) }
          : {}),
      });

      if (!operation || operation.status !== DEPLOYMENT_STATUSES.QUEUED) {
        return null;
      }

      const now = new Date(nowImpl());
      const leaseExpiresAt = new Date(now.getTime() + leaseMs);
      await operation.update(
        {
          status: DEPLOYMENT_STATUSES.RUNNING,
          workerId,
          leaseExpiresAt,
          startedAt: operation.startedAt || now,
          logs: appendLog(
            operation.logs || '',
            `Worker ${workerId} assumiu a execução de ${operation.operationType}.`,
            [],
            now,
          ),
        },
        txOpt,
      );

      return operation;
    });
  }

  async function claimNextQueuedOperation() {
    const queued = await Deployment.findAll({
      where: {
        status: DEPLOYMENT_STATUSES.QUEUED,
      },
      order: [['createdAt', 'ASC']],
      limit: 1,
    });
    if (!queued.length) return null;
    return claimOperation(queued[0].id);
  }

  async function executeOperation(operationId) {
    const operation = await claimOperation(operationId);
    if (!operation) return null;
    return runClaimedOperation(operation);
  }

  async function runClaimedOperation(operation) {
    const application = await Application.findOne({ where: { id: operation.applicationId } });
    if (!application) {
      await failOperation({
        operation,
        application: null,
        errorCode: 'APPLICATION_NOT_FOUND',
        errorMessage: 'Aplicação associada ao rollback não foi encontrada.',
      });
      return operation;
    }

    const secretValues = [];
    let startedContainerId = null;
    let activationCommitted = false;
    let trafficMayUseNewContainer = false;

    try {
      const databaseConfig = parseRuntimeConfig(operation.runtimeConfig).mysql;
      let databaseNetwork;
      if (databaseConfig) {
        if (!mysqlService) throw createWorkerError('MYSQL_UNAVAILABLE', 'Serviço MySQL gerenciado não configurado.');
        const resources = await mysqlService.ensureDatabase(operation, application);
        databaseNetwork = resources.network;
        await appendOperationLog(operation, 'MySQL privado disponível; volume persistente preservado.');
      }
      if (operation.operationType === OPERATION_TYPES.DEPLOY) {
        if (!prepareDeployment) throw createWorkerError('BUILD_UNAVAILABLE', 'Executor de build não configurado.');
        await prepareDeployment(operation, application);
      }
      const targetDeployment = operation.operationType === OPERATION_TYPES.DEPLOY ? operation : await Deployment.findOne({
        where: {
          id: operation.sourceDeploymentId,
          applicationId: application.id,
        },
      });
      if (!targetDeployment || (operation.operationType !== OPERATION_TYPES.DEPLOY && targetDeployment.status !== DEPLOYMENT_STATUSES.SUCCEEDED)) {
        throw createWorkerError(
          'TARGET_DEPLOYMENT_UNAVAILABLE',
          'A versão de origem selecionada para rollback não está mais disponível.',
        );
      }

      const previousActiveDeployment = operation.previousActiveDeploymentId
        ? await Deployment.findOne({
            where: {
              id: operation.previousActiveDeploymentId,
              applicationId: application.id,
            },
          })
        : null;

      // Etapa 6: verificar imagem exata e configuração necessária antes de subir container.
      const imageInfo = await dockerClient.inspectImage(targetDeployment.imageRef);
      if (imageInfo && Object.keys(imageInfo.volumes || {}).length) throw new Error('Imagens com VOLUME não são suportadas nesta versão.');
      if (!imageInfo) {
        throw createWorkerError(
          'IMAGE_NOT_FOUND',
          `Imagem Docker da versão selecionada não encontrada localmente (${targetDeployment.imageTag}).`,
        );
      }
      await appendOperationLog(
        operation,
        `Imagem validada por referência exata (${imageInfo.id || targetDeployment.imageRef}).`,
        secretValues,
        { leaseExpiresAt: new Date(nowImpl() + leaseMs) },
      );

      const resolvedSecrets = await resolveRuntimeSecrets(targetDeployment, application.id);
      secretValues.push(...resolvedSecrets.secretValues);
      if (targetDeployment.configSecretRef) {
        await appendOperationLog(
          operation,
          `Configuração criptografada validada (${Object.keys(resolvedSecrets.env).length} variáveis carregadas em memória).`,
          secretValues,
        );
      }

      // Etapa 7: iniciar novo container a partir da referência exata da imagem escolhida.
      const runtimeConfig = parseRuntimeConfig(targetDeployment.runtimeConfig, application.deploymentPort);
      if (runtimeConfig.mysql && operation.operationType === OPERATION_TYPES.DEPLOY) {
        await mysqlService.runMigrations(operation, application, targetDeployment.imageRef,
          resolvedSecrets.env, runtimeConfig.mysql.migrationCommand || []);
        await appendOperationLog(operation, 'Etapa de migrações MySQL concluída.', secretValues);
      }
      const labels = buildDockerLabels({
        applicationId: application.id,
        deploymentId: operation.id,
        commitSha: targetDeployment.commitSha,
        operationType: operation.operationType,
        sourceDeploymentId: targetDeployment.id,
      });

      const started = await dockerClient.runContainer({
        containerName: operation.containerName,
        imageRef: targetDeployment.imageRef,
        labels,
        port: runtimeConfig.port,
        env: resolvedSecrets.env,
        limits: runtimeConfig,
        additionalNetworks: databaseNetwork ? [databaseNetwork] : [],
      });
      startedContainerId = started.containerId;

      await appendOperationLog(
        operation,
        `Novo container iniciado (${operation.containerName}) com limites memory=${runtimeConfig.memoryLimit}, cpus=${runtimeConfig.cpuLimit}, pids=${runtimeConfig.pidsLimit}.`,
        secretValues,
        {
          containerId: startedContainerId,
          status: DEPLOYMENT_STATUSES.VERIFYING,
          leaseExpiresAt: new Date(nowImpl() + leaseMs),
        },
      );

      // Etapa 8: healthcheck com timeout antes de redirecionar tráfego.
      const health = await waitForContainerHealthy({
        dockerClient,
        containerId: startedContainerId,
        containerName: operation.containerName,
        port: runtimeConfig.port,
        path: runtimeConfig.healthcheckPath,
        timeoutMs: healthcheckOptions.timeoutMs ?? runtimeConfig.healthcheckTimeoutMs,
        intervalMs: healthcheckOptions.intervalMs,
        requestTimeoutMs: healthcheckOptions.requestTimeoutMs,
        fetchImpl,
        nowImpl,
        sleepImpl,
      });

      await appendOperationLog(
        operation,
        `Healthcheck aprovado em ${health.attempts} tentativa(s) (HTTP ${health.status}).`,
        secretValues,
        {
          status: DEPLOYMENT_STATUSES.SWITCHING,
          leaseExpiresAt: new Date(nowImpl() + leaseMs),
        },
      );

      // Etapa 9: somente após sucesso do healthcheck, redirecionar tráfego e atualizar versão ativa.
      await proxyAdapter.switchTraffic({
        applicationId: application.id,
        deploymentId: operation.id,
        containerName: operation.containerName,
        host: health.host,
        port: health.port,
      });
      trafficMayUseNewContainer = true;

      try {
        await runInTransaction(sequelize, async (transaction) => {
          const txOpt = transaction ? { transaction } : undefined;
          const now = new Date(nowImpl());
          const finalLogs = appendLog(
            operation.logs || '',
            `Tráfego redirecionado para ${operation.containerName} e versão ativa atualizada.`,
            secretValues,
            now,
          );
          await application.update(
            {
              activeDeploymentId: operation.id,
              activeOperationId: null,
            },
            txOpt,
          );
          await operation.update(
            {
              status: DEPLOYMENT_STATUSES.SUCCEEDED,
              logs: finalLogs,
              leaseExpiresAt: null,
              finishedAt: now,
              errorCode: null,
              errorMessage: null,
            },
            txOpt,
          );
        });
        activationCommitted = true;
      } catch (dbError) {
        let previousStateConfirmed = false;
        try {
          const persistedApp = await Application.findOne({ where: { id: application.id } });
          const persistedOperation = await Deployment.findOne({ where: { id: operation.id } });
          if (persistedApp?.activeDeploymentId === operation.id
            && persistedOperation?.status === DEPLOYMENT_STATUSES.SUCCEEDED) {
            // O COMMIT foi aplicado, mas sua confirmação pode ter se perdido.
            console.error('[infracode-worker] Ativação confirmada no banco após erro de COMMIT. Container preservado.');
            return persistedOperation;
          }
          previousStateConfirmed = Boolean(persistedApp && persistedOperation
            && persistedApp.activeDeploymentId === (operation.previousActiveDeploymentId || null)
            && persistedApp.activeOperationId === operation.id
            && persistedOperation.status === DEPLOYMENT_STATUSES.SWITCHING);
        } catch {
          // Sem confirmação do banco, conserva o container e o destino atual do proxy.
        }
        // Se falhou ao persistir no banco após trocar o proxy, reverte o proxy para a versão anterior.
        if (previousStateConfirmed && previousActiveDeployment
          && (previousActiveDeployment.containerId || previousActiveDeployment.containerName)) {
          try {
            const prevRuntime = parseRuntimeConfig(
              previousActiveDeployment.runtimeConfig,
              application.deploymentPort,
            );
            const prevEndpoint = await dockerClient.getContainerEndpoint(
              previousActiveDeployment.containerId || previousActiveDeployment.containerName,
              prevRuntime.port,
            );
            await proxyAdapter.switchTraffic({
              applicationId: application.id,
              deploymentId: previousActiveDeployment.id,
              containerName: previousActiveDeployment.containerName || prevEndpoint.containerName,
              host: prevEndpoint.host,
              port: prevEndpoint.port,
            });
            trafficMayUseNewContainer = false;
          } catch {
            // Reconciliação de recuperação após reinício tratará inconsistência residual.
          }
        }
        throw createWorkerError(
          'STATE_COMMIT_FAILED',
          `Falha ao atualizar versão ativa no banco após troca de tráfego: ${dbError.message}`,
          dbError,
        );
      }

      // Etapa 11: ajustar restart policy do container ativo e aplicar política de retenção.
      try {
        await dockerClient.finalizeContainerRestartPolicy(startedContainerId, application.id);
      } catch (error) {
        await appendOperationLog(
          operation,
          `Aviso ao atualizar política de reinício do container ativo: ${error.message}`,
          secretValues,
        );
      }

      await applyRetentionPolicy({
        application,
        activeDeploymentId: operation.id,
        previousActiveDeployment,
        operation,
        secretValues,
      });

      return operation;
    } catch (error) {
      if (error?.code === 'PROXY_SWITCH_UNCERTAIN') trafficMayUseNewContainer = true;
      if (error?.code === 'MYSQL_MIGRATION_UNCERTAIN') {
        await appendOperationLog(operation, error.message, secretValues, { errorCode: error.code, leaseExpiresAt: new Date(nowImpl() + leaseMs) });
        return operation;
      }
      if (activationCommitted) {
        // Falhas de manutenção não podem desfazer uma ativação já confirmada.
        const warning = `Aviso na manutenção pós-ativação: ${redactSecrets(error?.message || String(error), secretValues)}`;
        try {
          await appendOperationLog(operation, warning, secretValues);
        } catch {
          console.error('[infracode-worker]', warning);
        }
        return operation;
      }
      if (trafficMayUseNewContainer) {
        return deferReconciliation(operation,
          'Falha ao confirmar a ativação no banco ou restaurar o proxy. Containers e bloqueio da aplicação preservados para reconciliação.',
          secretValues);
      }
      // Etapa 10: em caso de falha, manter a versão atual atendendo, limpar novo container e registrar erro.
      await safeCleanupNewContainer(startedContainerId || operation.containerName, application.id, operation.id);
      await failOperation({
        operation,
        application,
        errorCode: error?.code || 'ROLLBACK_FAILED',
        errorMessage: error?.message || 'Erro inesperado durante o rollback.',
        secretValues,
      });
      return operation;
    }
  }

  async function recoverInterruptedOperations() {
    const now = new Date(nowImpl());
    const inFlight = await Deployment.findAll({
      where: {
        status: { [Op.in]: ACTIVE_EXECUTION_STATUSES },
      },
      order: [['createdAt', 'ASC']],
    });

    const recovered = [];

    for (const operation of inFlight) {
      const leaseExpired =
        !operation.leaseExpiresAt ||
        new Date(operation.leaseExpiresAt).getTime() <= now.getTime();
      if (!leaseExpired) continue;
      if (operation.operationType === OPERATION_TYPES.DEPLOY) await cleanupBuild(operation);
      if (operation.operationType === OPERATION_TYPES.DEPLOY && mysqlService?.cleanupMigration) {
        await mysqlService.cleanupMigration(operation, { id: operation.applicationId });
      }

      const application = await Application.findOne({ where: { id: operation.applicationId } });
      if (!application) continue;

      if (operation.status === DEPLOYMENT_STATUSES.SWITCHING) {
        let proxyTarget;
        try {
          proxyTarget = await proxyAdapter.getActiveTarget(application.id);
        } catch {
          await deferReconciliation(operation, 'Não foi possível consultar o destino do proxy. Containers preservados.');
          recovered.push({ id: operation.id, outcome: 'reconciliation_pending' });
          continue;
        }
        if (!proxyTarget) {
          await deferReconciliation(operation, 'Destino do proxy desconhecido. Containers preservados até confirmação.');
          recovered.push({ id: operation.id, outcome: 'reconciliation_pending' });
          continue;
        }
        const isProxyOnNewOperation =
          proxyTarget &&
          (proxyTarget.deploymentId === operation.id || proxyTarget.containerName === operation.containerName);

        if (isProxyOnNewOperation) {
          const containerRef = operation.containerId || operation.containerName;
          const containerInfo = containerRef
            ? await dockerClient.inspectContainer(containerRef).catch(() => null)
            : null;
          const isManagedAndRunning =
            containerInfo &&
            containerInfo.running &&
            containerInfo.labels?.[DOCKER_LABELS.MANAGED] === 'true' &&
            containerInfo.labels?.[DOCKER_LABELS.APPLICATION_ID] === application.id;

          let reconciledHealthy = false;
          if (isManagedAndRunning) {
            const runtimeConfig = parseRuntimeConfig(operation.runtimeConfig, application.deploymentPort);
            try {
              await waitForContainerHealthy({
                dockerClient,
                containerId: containerInfo.id || containerRef,
                containerName: operation.containerName,
                port: runtimeConfig.port,
                path: runtimeConfig.healthcheckPath,
                timeoutMs: Math.min(5000, healthcheckOptions.timeoutMs ?? runtimeConfig.healthcheckTimeoutMs),
                intervalMs: Math.min(500, healthcheckOptions.intervalMs ?? 500),
                requestTimeoutMs: Math.min(2500, healthcheckOptions.requestTimeoutMs ?? 2500),
                fetchImpl,
                nowImpl,
                sleepImpl,
              });
              reconciledHealthy = true;
            } catch {
              reconciledHealthy = false;
            }
          }

          if (reconciledHealthy) {
            await runInTransaction(sequelize, async (transaction) => {
              const txOpt = transaction ? { transaction } : undefined;
              const finalLogs = appendLog(
                operation.logs || '',
                'Recuperação após reinício: proxy já aponta para a nova versão saudável; consolidando versão ativa no banco.',
                [],
                now,
              );
              await application.update(
                { activeDeploymentId: operation.id, activeOperationId: null },
                txOpt,
              );
              await operation.update(
                {
                  status: DEPLOYMENT_STATUSES.SUCCEEDED,
                  logs: finalLogs,
                  leaseExpiresAt: null,
                  finishedAt: now,
                  errorCode: null,
                  errorMessage: null,
                },
                txOpt,
              );
            });

            const previousActiveDeployment = operation.previousActiveDeploymentId
              ? await Deployment.findOne({
                  where: { id: operation.previousActiveDeploymentId, applicationId: application.id },
                })
              : null;
            try {
              await dockerClient.finalizeContainerRestartPolicy(containerInfo.id || containerRef, application.id);
            } catch (error) {
              await appendOperationLog(operation,
                `Aviso ao atualizar política de reinício após reconciliação: ${error.message}`);
            }
            await applyRetentionPolicy({
              application,
              activeDeploymentId: operation.id,
              previousActiveDeployment,
              operation,
              secretValues: [],
            });
            recovered.push({ id: operation.id, outcome: 'reconciled_succeeded' });
            continue;
          }

          // Proxy apontou para novo container, mas ele não está saudável: reverte proxy para versão anterior.
          let previousTrafficRestored = false;
          if (operation.previousActiveDeploymentId) {
            const prev = await Deployment.findOne({
              where: { id: operation.previousActiveDeploymentId, applicationId: application.id },
            });
            if (prev && (prev.containerId || prev.containerName)) {
              try {
                const prevRuntime = parseRuntimeConfig(prev.runtimeConfig, application.deploymentPort);
                const prevEndpoint = await dockerClient.getContainerEndpoint(
                  prev.containerId || prev.containerName,
                  prevRuntime.port,
                );
                await proxyAdapter.switchTraffic({
                  applicationId: application.id,
                  deploymentId: prev.id,
                  containerName: prev.containerName || prevEndpoint.containerName,
                  host: prevEndpoint.host,
                  port: prevEndpoint.port,
                });
                previousTrafficRestored = true;
              } catch {
                // Registrado no erro abaixo.
              }
            }
          }

          if (!previousTrafficRestored) {
            await deferReconciliation(operation, 'Não foi possível restaurar o proxy para a versão anterior. Containers preservados.');
            recovered.push({ id: operation.id, outcome: 'reconciliation_pending' });
            continue;
          }

          await safeCleanupNewContainer(
            operation.containerId || operation.containerName,
            application.id,
            operation.id,
          );
          await failOperation({
            operation,
            application,
            errorCode: 'INTERRUPTED_SWITCH_REVERTED',
            errorMessage:
              'Worker interrompido durante a troca de tráfego com novo container indisponível; tráfego revertido para a versão anterior.',
          });
          recovered.push({ id: operation.id, outcome: 'reverted_failed' });
          continue;
        }
        if (proxyTarget.deploymentId !== operation.previousActiveDeploymentId) {
          await deferReconciliation(operation, 'Proxy aponta para um destino inesperado. Containers preservados.');
          recovered.push({ id: operation.id, outcome: 'reconciliation_pending' });
          continue;
        }
      }

      // Interrompido em running/verifying ou switching antes do proxy mudar: limpa container órfão e preserva versão ativa.
      await safeCleanupNewContainer(
        operation.containerId || operation.containerName,
        application.id,
        operation.id,
      );
      await failOperation({
        operation,
        application,
        errorCode: 'WORKER_INTERRUPTED',
        errorMessage:
          'Operação interrompida por reinício ou expiração de lease do worker; versão ativa anterior foi preservada.',
      });
      recovered.push({ id: operation.id, outcome: 'interrupted_failed' });
    }

    // Libera locks órfãos caso activeOperationId aponte para operação já finalizada.
    const lockedApps = await Application.findAll({
      where: {
        activeOperationId: { [Op.ne]: null },
      },
    });
    for (const app of lockedApps) {
      const op = await Deployment.findOne({
        where: { id: app.activeOperationId, applicationId: app.id },
      });
      if (!op || TERMINAL_STATUSES.includes(op.status)) {
        await app.update({ activeOperationId: null });
        recovered.push({ applicationId: app.id, outcome: 'stale_lock_cleared' });
      }
    }

    return recovered;
  }

  async function pollOnce() {
    const recovered = await recoverInterruptedOperations();
    const claimed = await claimNextQueuedOperation();
    if (!claimed) {
      return { recovered, processed: null };
    }
    const processed = await runClaimedOperation(claimed);
    return { recovered, processed };
  }

  function start({ pollIntervalMs = Number(process.env.INFRACODE_WORKER_POLL_MS || 2000) } = {}) {
    let stopped = false;
    let timer = null;

    const tick = async () => {
      if (stopped) return;
      try {
        await pollOnce();
      } catch (error) {
        console.error('[infracode-worker] Erro no ciclo de execução:', redactSecrets(error?.message || String(error)));
      } finally {
        if (!stopped) {
          timer = setTimeout(tick, pollIntervalMs);
        }
      }
    };

    tick();

    return {
      stop() {
        stopped = true;
        if (timer) clearTimeout(timer);
      },
    };
  }

  return {
    claimOperation,
    claimNextQueuedOperation,
    executeOperation,
    recoverInterruptedOperations,
    pollOnce,
    start,
  };
}

module.exports = {
  createRollbackExecutor,
};
