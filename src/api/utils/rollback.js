'use strict';

const {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} = require('node:crypto');

const OPERATION_TYPES = Object.freeze({
  DEPLOY: 'deploy',
  ROLLBACK: 'rollback',
});

const DEPLOYMENT_STATUSES = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  VERIFYING: 'verifying',
  SWITCHING: 'switching',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  CANCELED: 'canceled',
});

const IN_PROGRESS_STATUSES = Object.freeze([
  DEPLOYMENT_STATUSES.QUEUED,
  DEPLOYMENT_STATUSES.RUNNING,
  DEPLOYMENT_STATUSES.VERIFYING,
  DEPLOYMENT_STATUSES.SWITCHING,
]);

const TERMINAL_STATUSES = Object.freeze([
  DEPLOYMENT_STATUSES.SUCCEEDED,
  DEPLOYMENT_STATUSES.FAILED,
  DEPLOYMENT_STATUSES.CANCELED,
]);

const SCHEMA_COMPATIBILITIES = Object.freeze({
  COMPATIBLE: 'compatible',
  BREAKING: 'breaking',
  UNKNOWN: 'unknown',
});

const DOCKER_LABELS = Object.freeze({
  MANAGED: 'infracode.managed',
  APPLICATION_ID: 'infracode.application.id',
  DEPLOYMENT_ID: 'infracode.deployment.id',
  COMMIT: 'infracode.commit',
  OPERATION_TYPE: 'infracode.operation.type',
  SOURCE_DEPLOYMENT_ID: 'infracode.source.deployment.id',
});

const DATABASE_ROLLBACK_WARNING =
  'O rollback restaura apenas a imagem e o container da aplicação. Migrações e alterações no banco de dados não são revertidas automaticamente.';

const DEFAULT_LIMITS = Object.freeze({
  memory: '256m',
  cpus: '0.5',
  pidsLimit: 128,
  stopTimeoutSeconds: 10,
  healthcheckTimeoutMs: 30000,
  healthcheckIntervalMs: 1000,
  healthcheckRequestTimeoutMs: 5000,
  healthcheckPath: '/',
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const COMMIT_SHA_REGEX = /^[0-9a-f]{40}$/i;
const DIGEST_REGEX = /^sha256:[0-9a-f]{64}$/;
const IMAGE_REF_WITH_DIGEST_REGEX = /^(?:[a-z0-9][a-z0-9._/:=-]{0,180}@)?sha256:[0-9a-f]{64}$/;
const CONTAINER_NAME_REGEX = /^infracode-app-[a-z0-9-]+-deploy-[a-z0-9-]+$/;
const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9._:-]{8,128}$/;
const HEALTHCHECK_PATH_REGEX = /^\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]{0,200}$/;
const MEMORY_LIMIT_REGEX = /^(\d{2,4})([mg])$/i;
const ENV_KEY_REGEX = /^[A-Z_][A-Z0-9_]{0,127}$/;

function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

function isValidSafeIdentifier(value) {
  return typeof value === 'string' && SAFE_ID_REGEX.test(value.trim());
}

function isValidCommitSha(value) {
  return typeof value === 'string' && COMMIT_SHA_REGEX.test(value.trim());
}

function isValidDigest(value) {
  return typeof value === 'string' && DIGEST_REGEX.test(value.trim());
}

function isValidExactImageRef(value) {
  return typeof value === 'string' && IMAGE_REF_WITH_DIGEST_REGEX.test(value.trim());
}

function isValidContainerName(value) {
  return typeof value === 'string' && value.length <= 128 && CONTAINER_NAME_REGEX.test(value);
}

function isValidIdempotencyKey(value) {
  return typeof value === 'string' && IDEMPOTENCY_KEY_REGEX.test(value.trim());
}

function sanitizeIdFragment(value, maxLength = 20) {
  const cleaned = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) {
    throw new Error('Identificador inválido para recurso Docker.');
  }
  return cleaned.slice(0, maxLength);
}

function buildContainerName(applicationId, deploymentId) {
  const appPart = sanitizeIdFragment(applicationId, 20);
  const deployPart = sanitizeIdFragment(deploymentId, 20);
  const name = `infracode-app-${appPart}-deploy-${deployPart}`;
  if (!isValidContainerName(name)) {
    throw new Error('Nome de container gerado é inválido.');
  }
  return name;
}

function buildImageTag(applicationId, deploymentId, commitSha) {
  if (!isValidCommitSha(commitSha)) {
    throw new Error('SHA de commit inválido.');
  }
  const appPart = sanitizeIdFragment(applicationId, 20);
  const deployPart = sanitizeIdFragment(deploymentId, 20);
  const shortSha = commitSha.toLowerCase().slice(0, 7);
  return `infracode/app-${appPart}:deploy-${deployPart}-${shortSha}`;
}

function buildDockerLabels({ applicationId, deploymentId, commitSha, operationType = OPERATION_TYPES.ROLLBACK, sourceDeploymentId = null }) {
  if (!isValidSafeIdentifier(applicationId)) {
    throw new Error('applicationId inválido para labels Docker.');
  }
  if (!isValidSafeIdentifier(deploymentId)) {
    throw new Error('deploymentId inválido para labels Docker.');
  }
  if (!isValidCommitSha(commitSha)) {
    throw new Error('commitSha inválido para labels Docker.');
  }

  const labels = {
    [DOCKER_LABELS.MANAGED]: 'true',
    [DOCKER_LABELS.APPLICATION_ID]: String(applicationId),
    [DOCKER_LABELS.DEPLOYMENT_ID]: String(deploymentId),
    [DOCKER_LABELS.COMMIT]: commitSha.toLowerCase(),
    [DOCKER_LABELS.OPERATION_TYPE]: operationType,
  };

  if (sourceDeploymentId && isValidSafeIdentifier(sourceDeploymentId)) {
    labels[DOCKER_LABELS.SOURCE_DEPLOYMENT_ID] = String(sourceDeploymentId);
  }

  return labels;
}

function parseRuntimeConfig(raw, fallbackPort = 3000) {
  let parsed = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    parsed = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const decoded = JSON.parse(raw);
      if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
        parsed = decoded;
      }
    } catch {
      parsed = {};
    }
  }

  if (parsed.volumes || parsed.mounts || parsed.command) throw new Error('Configuração com volumes ou comando personalizado ainda não suportada.');
  const portCandidate = Number(parsed.port ?? fallbackPort);
  const port = Number.isInteger(portCandidate) && portCandidate >= 1 && portCandidate <= 65535
    ? portCandidate
    : fallbackPort;

  const healthcheckPath =
    typeof parsed.healthcheckPath === 'string' && HEALTHCHECK_PATH_REGEX.test(parsed.healthcheckPath)
      ? parsed.healthcheckPath
      : DEFAULT_LIMITS.healthcheckPath;

  const memory = normalizeMemoryLimit(parsed.memoryLimit ?? parsed.memory);
  const cpus = normalizeCpuLimit(parsed.cpuLimit ?? parsed.cpus);
  const pidsLimit = clampInteger(parsed.pidsLimit, 32, 512, DEFAULT_LIMITS.pidsLimit);
  const stopTimeoutSeconds = clampInteger(parsed.stopTimeoutSeconds, 3, 60, DEFAULT_LIMITS.stopTimeoutSeconds);
  const healthcheckTimeoutMs = clampInteger(
    parsed.healthcheckTimeoutMs,
    1000,
    120000,
    DEFAULT_LIMITS.healthcheckTimeoutMs,
  );
  const envKeys = Array.isArray(parsed.envKeys)
    ? parsed.envKeys.filter((key) => typeof key === 'string' && ENV_KEY_REGEX.test(key))
    : [];

  return {
    port,
    mysql: parsed.mysql || null,
    healthcheckPath,
    memoryLimit: memory,
    cpuLimit: cpus,
    pidsLimit,
    stopTimeoutSeconds,
    healthcheckTimeoutMs,
    envKeys,
  };
}

function normalizeMemoryLimit(value) {
  if (typeof value !== 'string') return DEFAULT_LIMITS.memory;
  const trimmed = value.trim().toLowerCase();
  const match = trimmed.match(MEMORY_LIMIT_REGEX);
  if (!match) return DEFAULT_LIMITS.memory;
  const amount = Number(match[1]);
  const unit = match[2];
  const megabytes = unit === 'g' ? amount * 1024 : amount;
  if (megabytes < 32 || megabytes > 1024) return DEFAULT_LIMITS.memory;
  return `${megabytes}m`;
}

function normalizeCpuLimit(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0.1 || numeric > 2.0) {
    return DEFAULT_LIMITS.cpus;
  }
  return String(Math.round(numeric * 100) / 100);
}

function clampInteger(value, min, max, fallback) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < min || numeric > max) {
    return fallback;
  }
  return numeric;
}

function deriveEncryptionKey(secretKey) {
  if (!secretKey || typeof secretKey !== 'string' || secretKey.trim().length < 16) {
    throw new Error('INFRACODE_CONFIG_KEY ausente ou muito curta (mínimo 16 caracteres).');
  }
  return createHash('sha256').update(secretKey.trim(), 'utf8').digest();
}

function sanitizeEnvMap(envMap) {
  if (!envMap || typeof envMap !== 'object' || Array.isArray(envMap)) {
    throw new Error('Mapa de variáveis de ambiente inválido.');
  }
  const normalized = {};
  for (const [key, value] of Object.entries(envMap)) {
    if (!ENV_KEY_REGEX.test(key)) {
      throw new Error(`Nome de variável de ambiente inválido: ${key}`);
    }
    if (value === undefined || value === null) continue;
    const strValue = String(value);
    if (strValue.includes('\0') || strValue.includes('\r') || strValue.includes('\n')) {
      throw new Error(`Valor inválido para variável de ambiente ${key}.`);
    }
    normalized[key] = strValue;
  }
  return normalized;
}

function encryptConfigPayload(envMap, secretKey, keyVersion = 'v1') {
  const normalized = sanitizeEnvMap(envMap);
  const sortedKeys = Object.keys(normalized).sort();
  const canonical = JSON.stringify(
    Object.fromEntries(sortedKeys.map((key) => [key, normalized[key]])),
  );
  const checksum = createHash('sha256').update(canonical, 'utf8').digest('hex');
  const key = deriveEncryptionKey(secretKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(canonical, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    encryptedPayload: `${keyVersion}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`,
    keyVersion,
    envKeys: sortedKeys,
    checksum,
  };
}

function decryptConfigPayload(encryptedPayload, secretKey, expectedChecksum = null) {
  if (typeof encryptedPayload !== 'string' || !encryptedPayload.trim()) {
    throw new Error('Configuração criptografada ausente.');
  }
  const parts = encryptedPayload.split(':');
  if (parts.length !== 4) {
    throw new Error('Formato de configuração criptografada inválido.');
  }
  const [, ivHex, authTagHex, cipherHex] = parts;
  const key = deriveEncryptionKey(secretKey);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherHex, 'hex')),
    decipher.final(),
  ]).toString('utf8');

  if (expectedChecksum) {
    const actualChecksum = createHash('sha256').update(decrypted, 'utf8').digest('hex');
    if (actualChecksum !== expectedChecksum) {
      throw new Error('Integridade da configuração comprometida (checksum divergente).');
    }
  }

  const parsed = JSON.parse(decrypted);
  return sanitizeEnvMap(parsed);
}

function redactSecrets(text, secretValues = []) {
  let output = String(text ?? '');
  for (const secret of secretValues) {
    if (typeof secret === 'string' && secret.length >= 4) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  output = output.replace(
    /(\b(?:PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY|DATABASE_URL|MYSQL_PASSWORD|DB_PASSWORD)\s*[=:]\s*)([^\s'"]+)/gi,
    '$1[REDACTED]',
  );
  output = output.replace(
    /(https?:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi,
    '$1[REDACTED]$3',
  );
  return output;
}

function toTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function detectSchemaIncompatibility(targetDeployment, allDeployments = [], activeDeploymentId = null) {
  const reasons = [];

  if (targetDeployment.schemaCompatibility === SCHEMA_COMPATIBILITIES.BREAKING) {
    reasons.push(
      targetDeployment.schemaNotes ||
        'A versão selecionada está marcada com incompatibilidade de schema de banco de dados.',
    );
  }

  const targetTime = toTimestamp(targetDeployment.createdAt ?? targetDeployment.created_at) || 0;
  const active = allDeployments.find((item) => item.id === activeDeploymentId) || null;
  const activeTime = active ? (toTimestamp(active.createdAt ?? active.created_at) || Date.now()) : Date.now();

  for (const item of allDeployments) {
    if (item.id === targetDeployment.id) continue;
    if (item.status !== DEPLOYMENT_STATUSES.SUCCEEDED) continue;
    const itemTime = toTimestamp(item.createdAt ?? item.created_at) || 0;
    if (itemTime > targetTime && itemTime <= activeTime && item.schemaCompatibility === SCHEMA_COMPATIBILITIES.BREAKING) {
      const shortSha = String(item.commitSha || '').slice(0, 7);
      reasons.push(
        item.schemaNotes ||
          `Uma versão posterior (${shortSha || item.id}) aplicou mudança incompatível de schema (${item.schemaVersion || 'breaking'}).`,
      );
    }
  }

  return {
    incompatible: reasons.length > 0,
    reasons,
    warning: DATABASE_ROLLBACK_WARNING,
  };
}

function isSameEffectiveVersion(target, active) {
  if (!target || !active) return false;
  if (target.id === active.id) return true;
  if (
    active.operationType === OPERATION_TYPES.ROLLBACK &&
    active.sourceDeploymentId === target.id &&
    active.imageRef === target.imageRef &&
    (active.configSecretRef || null) === (target.configSecretRef || null)
  ) {
    const targetCfg = parseRuntimeConfig(target.runtimeConfig);
    const activeCfg = parseRuntimeConfig(active.runtimeConfig);
    return targetCfg.port === activeCfg.port && targetCfg.healthcheckPath === activeCfg.healthcheckPath;
  }
  return false;
}

function evaluateRollbackEligibility(deployment, { activeDeployment = null, allDeployments = [], hasActiveOperation = false } = {}) {
  if (deployment.imageDigest === 'pruned') return { eligible: false, reasonCode: 'IMAGE_PRUNED', reason: 'Imagem removida pela política de retenção.', schema: { incompatible: false, reasons: [] } };
  const schema = detectSchemaIncompatibility(deployment, allDeployments, activeDeployment?.id || null);

  if (deployment.status !== DEPLOYMENT_STATUSES.SUCCEEDED) {
    return {
      eligible: false,
      reasonCode: 'NOT_SUCCEEDED',
      reason: 'Apenas versões concluídas com sucesso podem receber rollback.',
      schema,
    };
  }

  if (activeDeployment && isSameEffectiveVersion(deployment, activeDeployment)) {
    return {
      eligible: false,
      reasonCode: 'ALREADY_ACTIVE',
      reason: 'Esta versão já está ativa na aplicação.',
      schema,
    };
  }

  if (!isValidExactImageRef(deployment.imageRef)) {
    return {
      eligible: false,
      reasonCode: 'INVALID_IMAGE_REF',
      reason: 'A versão não possui referência imutável (ID ou digest) de imagem Docker.',
      schema,
    };
  }

  if (hasActiveOperation) {
    return {
      eligible: false,
      reasonCode: 'OPERATION_IN_PROGRESS',
      reason: 'Já existe um deploy ou rollback em andamento para esta aplicação.',
      schema,
    };
  }

  return {
    eligible: true,
    reasonCode: null,
    reason: null,
    schema,
  };
}

function serializeDeployment(deployment, { activeDeployment = null, allDeployments = [], hasActiveOperation = false } = {}) {
  const runtimeConfig = parseRuntimeConfig(deployment.runtimeConfig);
  const eligibility = evaluateRollbackEligibility(deployment, {
    activeDeployment,
    allDeployments,
    hasActiveOperation,
  });

  return {
    id: deployment.id,
    applicationId: deployment.applicationId,
    operationType: deployment.operationType,
    sourceDeploymentId: deployment.sourceDeploymentId ?? null,
    previousActiveDeploymentId: deployment.previousActiveDeploymentId ?? null,
    branch: deployment.branch,
    commitSha: deployment.commitSha,
    shortCommitSha: String(deployment.commitSha || '').slice(0, 7),
    imageTag: deployment.imageTag,
    imageRef: deployment.imageRef,
    imageDigest: deployment.imageDigest ?? null,
    containerName: deployment.containerName ?? null,
    status: deployment.status,
    isActive: Boolean(activeDeployment && deployment.id === activeDeployment.id),
    rollbackEligible: eligibility.eligible,
    rollbackBlockedReasonCode: eligibility.reasonCode,
    rollbackBlockedReason: eligibility.reason,
    runtimeConfig: {
      port: runtimeConfig.port,
      healthcheckPath: runtimeConfig.healthcheckPath,
      memoryLimit: runtimeConfig.memoryLimit,
      cpuLimit: runtimeConfig.cpuLimit,
      pidsLimit: runtimeConfig.pidsLimit,
      healthcheckTimeoutMs: runtimeConfig.healthcheckTimeoutMs,
      envKeys: runtimeConfig.envKeys,
    },
    hasConfigSnapshot: Boolean(deployment.configSecretRef),
    schemaVersion: deployment.schemaVersion ?? null,
    schemaCompatibility: deployment.schemaCompatibility || SCHEMA_COMPATIBILITIES.UNKNOWN,
    schemaNotes: deployment.schemaNotes ?? null,
    schemaIncompatible: eligibility.schema.incompatible,
    schemaIncompatibilityReasons: eligibility.schema.reasons,
    databaseWarning: DATABASE_ROLLBACK_WARNING,
    recoveryProcedure: deployment.recoveryProcedure ?? null,
    errorCode: deployment.errorCode ?? null,
    errorMessage: deployment.errorMessage ? redactSecrets(deployment.errorMessage) : null,
    logs: redactSecrets(deployment.logs || ''),
    startedAt: toTimestamp(deployment.startedAt ?? deployment.started_at),
    finishedAt: toTimestamp(deployment.finishedAt ?? deployment.finished_at),
    createdAt: toTimestamp(deployment.createdAt ?? deployment.created_at),
    updatedAt: toTimestamp(deployment.updatedAt ?? deployment.updated_at),
  };
}

module.exports = {
  OPERATION_TYPES,
  DEPLOYMENT_STATUSES,
  IN_PROGRESS_STATUSES,
  TERMINAL_STATUSES,
  SCHEMA_COMPATIBILITIES,
  DOCKER_LABELS,
  DATABASE_ROLLBACK_WARNING,
  DEFAULT_LIMITS,
  isValidUuid,
  isValidSafeIdentifier,
  isValidCommitSha,
  isValidDigest,
  isValidExactImageRef,
  isValidContainerName,
  isValidIdempotencyKey,
  sanitizeIdFragment,
  buildContainerName,
  buildImageTag,
  buildDockerLabels,
  parseRuntimeConfig,
  encryptConfigPayload,
  decryptConfigPayload,
  redactSecrets,
  toTimestamp,
  detectSchemaIncompatibility,
  isSameEffectiveVersion,
  evaluateRollbackEligibility,
  serializeDeployment,
};
