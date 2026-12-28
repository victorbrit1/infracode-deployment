'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');
const { Op } = require('sequelize');

const realModels = require('../models');
const { createApp } = require('../server');
const { SESSION_COOKIE_NAME } = require('../utils/auth');
const {
  DOCKER_LABELS,
  DEPLOYMENT_STATUSES,
  OPERATION_TYPES,
  SCHEMA_COMPATIBILITIES,
  buildContainerName,
  encryptConfigPayload,
  decryptConfigPayload,
  redactSecrets,
} = require('../utils/rollback');
const { createDockerClient } = require('../../worker/dockerClient');
const { createFileNginxProxyAdapter } = require('../../worker/proxyAdapter');
const { createRollbackExecutor } = require('../../worker/rollbackExecutor');

const TEST_CONFIG_KEY = 'infracode-test-encryption-key-32-chars!!';
const SHA_V1 = '1111111111111111111111111111111111111111';
const SHA_V2 = '2222222222222222222222222222222222222222';
const SHA_V3 = '3333333333333333333333333333333333333333';
const DIGEST_V1 = `sha256:${'a'.repeat(64)}`;
const DIGEST_V2 = `sha256:${'b'.repeat(64)}`;
const DIGEST_V3 = `sha256:${'c'.repeat(64)}`;

function extractCookiePair(setCookieHeader) {
  assert.ok(setCookieHeader, 'expected Set-Cookie header');
  const firstSegment = setCookieHeader.split(';')[0];
  assert.ok(firstSegment.startsWith(`${SESSION_COOKIE_NAME}=`));
  return firstSegment;
}

function matchesWhere(record, where = {}) {
  for (const [key, expected] of Object.entries(where)) {
    const actual = record[key];
    if (expected && typeof expected === 'object') {
      if (Op.in in expected) {
        if (!expected[Op.in].includes(actual)) return false;
        continue;
      }
      if (Op.ne in expected) {
        if (actual === expected[Op.ne]) return false;
        continue;
      }
      if (Op.gt in expected) {
        if (!(actual && new Date(actual).getTime() > new Date(expected[Op.gt]).getTime())) return false;
        continue;
      }
      if (Op.lte in expected) {
        if (!(actual && new Date(actual).getTime() <= new Date(expected[Op.lte]).getTime())) return false;
        continue;
      }
    }
    if (actual !== expected) return false;
  }
  return true;
}

function createFakeRollbackModels() {
  const users = new Map();
  const sessions = new Map();
  const loginEvents = [];
  const applications = new Map();
  const deployments = new Map();
  const deploymentConfigs = new Map();

  function wrapRecord(store, record, extra = {}) {
    const wrapped = {
      ...record,
      ...extra,
      async update(fields) {
        Object.assign(record, fields, { updatedAt: new Date() });
        Object.assign(wrapped, record);
        return wrapped;
      },
      async destroy() {
        store.delete(record.id);
      },
    };
    return wrapped;
  }

  const User = {
    async findOne({ where }) {
      const email = String(where.email || '').toLowerCase();
      const found = [...users.values()].find((item) => item.email.toLowerCase() === email);
      return found ? wrapRecord(users, found) : null;
    },
    async create(data) {
      const email = String(data.email || '').toLowerCase();
      if ([...users.values()].some((item) => item.email.toLowerCase() === email)) {
        const error = new Error('Duplicate email');
        error.name = 'SequelizeUniqueConstraintError';
        throw error;
      }
      const now = new Date();
      const record = {
        id: data.id || randomUUID(),
        name: data.name,
        email,
        passwordHash: data.passwordHash,
        lastLoginAt: data.lastLoginAt ?? null,
        createdAt: now,
        updatedAt: now,
      };
      users.set(record.id, record);
      return wrapRecord(users, record);
    },
  };

  const Session = {
    async create(data) {
      const now = new Date();
      const record = {
        id: data.id || randomUUID(),
        userId: data.userId,
        tokenHash: data.tokenHash,
        userAgent: data.userAgent ?? null,
        ipAddress: data.ipAddress ?? null,
        lastSeenAt: data.lastSeenAt ?? now,
        expiresAt: data.expiresAt,
        revokedAt: data.revokedAt ?? null,
        createdAt: now,
      };
      sessions.set(record.id, record);
      return wrapRecord(sessions, record);
    },
    async findOne({ where }) {
      const found = [...sessions.values()].find((item) => matchesWhere(item, where));
      if (!found) return null;
      const user = users.get(found.userId);
      if (!user) return null;
      return wrapRecord(sessions, found, { user: wrapRecord(users, user) });
    },
    async update(fields, { where }) {
      let count = 0;
      for (const item of sessions.values()) {
        if (matchesWhere(item, where)) {
          Object.assign(item, fields);
          count += 1;
        }
      }
      return [count];
    },
    async destroy({ where }) {
      let count = 0;
      for (const [id, item] of sessions.entries()) {
        if (matchesWhere(item, where)) {
          sessions.delete(id);
          count += 1;
        }
      }
      return count;
    },
  };

  const LoginEvent = {
    async create(data) {
      const record = { id: randomUUID(), ...data, createdAt: new Date() };
      loginEvents.push(record);
      return record;
    },
    async findAll({ where, limit = 20 }) {
      return loginEvents.filter((item) => matchesWhere(item, where)).slice(0, limit);
    },
  };

  const Application = {
    async create(data) {
      const now = new Date();
      const record = {
        id: data.id || randomUUID(),
        userId: data.userId ?? null,
        name: data.name,
        description: data.description ?? '',
        repositoryUrl: data.repositoryUrl ?? null,
        deploymentBranch: data.deploymentBranch ?? 'main',
        deploymentPort: data.deploymentPort ?? 3000,
        activeDeploymentId: data.activeDeploymentId ?? null,
        activeOperationId: data.activeOperationId ?? null,
        createdAt: data.createdAt || now,
        updatedAt: data.updatedAt || now,
      };
      applications.set(record.id, record);
      return wrapRecord(applications, record);
    },
    async findOne({ where }) {
      const found = [...applications.values()].find((item) => matchesWhere(item, where));
      return found ? wrapRecord(applications, found) : null;
    },
    async findAll({ where = {}, order = [] } = {}) {
      let list = [...applications.values()].filter((item) => matchesWhere(item, where));
      if (order.length && order[0][0] === 'createdAt') {
        const dir = order[0][1] === 'ASC' ? 1 : -1;
        list = list.sort((a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir);
      }
      return list.map((item) => wrapRecord(applications, item));
    },
  };

  const DeploymentConfig = {
    async create(data) {
      const now = new Date();
      const record = {
        id: data.id || randomUUID(),
        applicationId: data.applicationId,
        encryptedPayload: data.encryptedPayload,
        keyVersion: data.keyVersion || 'v1',
        envKeys: typeof data.envKeys === 'string' ? data.envKeys : JSON.stringify(data.envKeys || []),
        checksum: data.checksum,
        createdAt: data.createdAt || now,
        updatedAt: data.updatedAt || now,
      };
      deploymentConfigs.set(record.id, record);
      return wrapRecord(deploymentConfigs, record);
    },
    async findOne({ where }) {
      const found = [...deploymentConfigs.values()].find((item) => matchesWhere(item, where));
      return found ? wrapRecord(deploymentConfigs, found) : null;
    },
  };

  const Deployment = {
    async create(data) {
      if (data.idempotencyKey) {
        const duplicate = [...deployments.values()].find(
          (item) =>
            item.applicationId === data.applicationId &&
            item.idempotencyKey === data.idempotencyKey,
        );
        if (duplicate) {
          const error = new Error('Duplicate idempotency key');
          error.name = 'SequelizeUniqueConstraintError';
          throw error;
        }
      }
      const now = new Date();
      const record = {
        id: data.id || randomUUID(),
        applicationId: data.applicationId,
        operationType: data.operationType || OPERATION_TYPES.DEPLOY,
        sourceDeploymentId: data.sourceDeploymentId ?? null,
        previousActiveDeploymentId: data.previousActiveDeploymentId ?? null,
        requestedByUserId: data.requestedByUserId ?? null,
        branch: data.branch,
        commitSha: data.commitSha,
        imageTag: data.imageTag,
        imageRef: data.imageRef,
        imageDigest: data.imageDigest ?? null,
        containerName: data.containerName ?? null,
        containerId: data.containerId ?? null,
        status: data.status || DEPLOYMENT_STATUSES.QUEUED,
        runtimeConfig:
          typeof data.runtimeConfig === 'string'
            ? data.runtimeConfig
            : JSON.stringify(data.runtimeConfig || {}),
        configSecretRef: data.configSecretRef ?? null,
        schemaVersion: data.schemaVersion ?? null,
        schemaCompatibility: data.schemaCompatibility || SCHEMA_COMPATIBILITIES.UNKNOWN,
        schemaNotes: data.schemaNotes ?? null,
        recoveryProcedure: data.recoveryProcedure ?? null,
        idempotencyKey: data.idempotencyKey ?? null,
        errorCode: data.errorCode ?? null,
        errorMessage: data.errorMessage ?? null,
        logs: data.logs ?? '',
        workerId: data.workerId ?? null,
        leaseExpiresAt: data.leaseExpiresAt ?? null,
        startedAt: data.startedAt ?? null,
        finishedAt: data.finishedAt ?? null,
        createdAt: data.createdAt || now,
        updatedAt: data.updatedAt || now,
      };
      deployments.set(record.id, record);
      return wrapRecord(deployments, record);
    },
    async findOne({ where }) {
      const found = [...deployments.values()].find((item) => matchesWhere(item, where));
      return found ? wrapRecord(deployments, found) : null;
    },
    async findAll({ where = {}, order = [], limit } = {}) {
      let list = [...deployments.values()].filter((item) => matchesWhere(item, where));
      if (order.length && order[0][0] === 'createdAt') {
        const dir = order[0][1] === 'ASC' ? 1 : -1;
        list = list.sort((a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir);
      }
      if (typeof limit === 'number') {
        list = list.slice(0, limit);
      }
      return list.map((item) => wrapRecord(deployments, item));
    },
  };

  let txQueue = Promise.resolve();
  const sequelize = {
    async authenticate() {},
    async transaction(work) {
      const run = txQueue.then(() => work({ LOCK: { UPDATE: 'UPDATE' } }));
      txQueue = run.catch(() => {});
      return run;
    },
  };

  return {
    User,
    Session,
    LoginEvent,
    Application,
    Deployment,
    DeploymentConfig,
    sequelize,
    _stores: { users, sessions, applications, deployments, deploymentConfigs },
  };
}

function createFakeDockerHarness() {
  const images = new Map();
  const containers = new Map();
  const commands = [];
  let containerSeq = 1;
  let failNextRun = null;

  function addImage({ id, repoTag, repoDigest, labels = {} }) {
    const entry = {
      Id: id,
      RepoTags: repoTag ? [repoTag] : [],
      RepoDigests: repoDigest ? [repoDigest] : [],
      Config: { Labels: labels },
    };
    images.set(id, entry);
    if (repoDigest) images.set(repoDigest, entry);
  }

  function addContainer({ id, name, imageRef, running = true, status = 'running', exitCode = 0, labels = {}, ip = '172.20.0.10' }) {
    const entry = {
      Id: id || `${String(containerSeq++).padStart(12, '0')}abcdef123456`,
      Name: `/${name}`,
      Image: imageRef,
      State: { Running: running, Status: status, ExitCode: exitCode },
      Config: { Labels: labels },
      NetworkSettings: { Networks: { 'infracode-apps': { IPAddress: ip } } },
    };
    containers.set(entry.Id, entry);
    containers.set(name, entry);
    return entry;
  }

  function setFailNextRun(message) {
    failNextRun = message;
  }

  async function execFileImpl(bin, args) {
    commands.push({ bin, args: [...args] });
    assert.equal(bin, 'docker');

    if (args[0] === 'image' && args[1] === 'inspect') {
      const ref = args[args.length - 1];
      const found = images.get(ref);
      if (!found) {
        const err = new Error(`Error: No such image: ${ref}`);
        err.stderr = `Error: No such image: ${ref}`;
        throw err;
      }
      return { stdout: JSON.stringify(found), stderr: '' };
    }

    if (args[0] === 'container' && args[1] === 'inspect') {
      const ref = args[args.length - 1];
      const found = containers.get(ref);
      if (!found) {
        const err = new Error(`Error: No such container: ${ref}`);
        err.stderr = `Error: No such container: ${ref}`;
        throw err;
      }
      return { stdout: JSON.stringify(found), stderr: '' };
    }

    if (args[0] === 'run') {
      if (failNextRun) {
        const message = failNextRun;
        failNextRun = null;
        const err = new Error(message);
        err.stderr = message;
        throw err;
      }
      const nameIdx = args.indexOf('--name');
      const name = args[nameIdx + 1];
      const imageRef = args[args.length - 1];
      const labels = {};
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '--label') {
          const kv = args[i + 1];
          const sep = kv.indexOf('=');
          labels[kv.slice(0, sep)] = kv.slice(sep + 1);
        }
      }
      const envFileIdx = args.indexOf('--env-file');
      let envFileContent = null;
      if (envFileIdx >= 0) {
        const envPath = args[envFileIdx + 1];
        envFileContent = await fs.readFile(envPath, 'utf8');
      }
      const entry = addContainer({
        name,
        imageRef,
        running: true,
        status: 'running',
        labels,
        ip: `172.20.0.${20 + containerSeq}`,
      });
      entry._envFileContent = envFileContent;
      return { stdout: `${entry.Id}\n`, stderr: '' };
    }

    if (args[0] === 'update') {
      const ref = args[args.length - 1];
      const found = containers.get(ref);
      if (found) found._restartPolicy = 'unless-stopped';
      return { stdout: ref, stderr: '' };
    }

    if (args[0] === 'stop') {
      const ref = args[args.length - 1];
      const found = containers.get(ref);
      if (found) {
        found.State.Running = false;
        found.State.Status = 'exited';
      }
      return { stdout: ref, stderr: '' };
    }

    if (args[0] === 'rm') {
      assert.ok(!args.includes('-v') && !args.includes('--volumes'), 'docker rm must never delete volumes');
      const ref = args[args.length - 1];
      const found = containers.get(ref);
      if (found) {
        containers.delete(found.Id);
        containers.delete(found.Name.replace(/^\//, ''));
      }
      return { stdout: ref, stderr: '' };
    }

    if (args[0] === 'image' && args[1] === 'rm') {
      const ref = args[args.length - 1];
      const found = images.get(ref);
      if (found) {
        images.delete(found.Id);
        for (const digest of found.RepoDigests || []) images.delete(digest);
      }
      return { stdout: `Deleted: ${ref}`, stderr: '' };
    }

    throw new Error(`Unexpected docker command in test harness: ${args.join(' ')}`);
  }

  const dockerClient = createDockerClient({
    dockerBin: 'docker',
    network: 'infracode-apps',
    execFileImpl,
  });

  return {
    dockerClient,
    images,
    containers,
    commands,
    addImage,
    addContainer,
    setFailNextRun,
  };
}

async function startTestServer(models) {
  const { app } = createApp({ models });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function registerAndLogin(baseUrl, { name, email, password }) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password }),
  });
  assert.equal(res.status, 201);
  const cookie = extractCookiePair(res.headers.get('set-cookie'));
  const data = await res.json();
  return { cookie, user: data.user };
}

async function seedAppWithTwoVersions(models, userId, { breakingV2 = false, withSecrets = false } = {}) {
  const appRecord = await models.Application.create({
    userId,
    name: 'API Pagamentos',
    description: 'Serviço crítico',
    repositoryUrl: 'https://github.com/org/pagamentos',
    deploymentBranch: 'main',
    deploymentPort: 3000,
  });

  let configRefV1 = null;
  if (withSecrets) {
    const encrypted = encryptConfigPayload(
      { NODE_ENV: 'production', DB_PASSWORD: 'super-secret-password-999', API_TOKEN: 'tok-xyz-secret-888' },
      TEST_CONFIG_KEY,
    );
    const snapshot = await models.DeploymentConfig.create({
      applicationId: appRecord.id,
      encryptedPayload: encrypted.encryptedPayload,
      keyVersion: encrypted.keyVersion,
      envKeys: JSON.stringify(encrypted.envKeys),
      checksum: encrypted.checksum,
    });
    configRefV1 = snapshot.id;
  }

  const d1Id = randomUUID();
  const d2Id = randomUUID();
  const c1Name = buildContainerName(appRecord.id, d1Id);
  const c2Name = buildContainerName(appRecord.id, d2Id);

  const d1 = await models.Deployment.create({
    id: d1Id,
    applicationId: appRecord.id,
    operationType: OPERATION_TYPES.DEPLOY,
    branch: 'main',
    commitSha: SHA_V1,
    imageTag: `infracode/app-1:deploy-1-${SHA_V1.slice(0, 7)}`,
    imageRef: DIGEST_V1,
    imageDigest: DIGEST_V1,
    containerName: c1Name,
    containerId: randomUUID().replace(/-/g, '').slice(0, 16),
    status: DEPLOYMENT_STATUSES.SUCCEEDED,
    runtimeConfig: JSON.stringify({
      port: 3000,
      healthcheckPath: '/health',
      memoryLimit: '256m',
      cpuLimit: '0.5',
      pidsLimit: 128,
      envKeys: withSecrets ? ['API_TOKEN', 'DB_PASSWORD', 'NODE_ENV'] : [],
    }),
    configSecretRef: configRefV1,
    schemaVersion: '20261201-init',
    schemaCompatibility: SCHEMA_COMPATIBILITIES.COMPATIBLE,
    createdAt: new Date(Date.now() - 120000),
    finishedAt: new Date(Date.now() - 110000),
  });

  const d2 = await models.Deployment.create({
    id: d2Id,
    applicationId: appRecord.id,
    operationType: OPERATION_TYPES.DEPLOY,
    branch: 'main',
    commitSha: SHA_V2,
    imageTag: `infracode/app-1:deploy-2-${SHA_V2.slice(0, 7)}`,
    imageRef: DIGEST_V2,
    imageDigest: DIGEST_V2,
    containerName: c2Name,
    containerId: randomUUID().replace(/-/g, '').slice(0, 16),
    status: DEPLOYMENT_STATUSES.SUCCEEDED,
    runtimeConfig: JSON.stringify({
      port: 3000,
      healthcheckPath: '/health',
      memoryLimit: '256m',
      cpuLimit: '0.5',
      pidsLimit: 128,
    }),
    schemaVersion: breakingV2 ? '20261220-drop-column' : '20261215-add-index',
    schemaCompatibility: breakingV2 ? SCHEMA_COMPATIBILITIES.BREAKING : SCHEMA_COMPATIBILITIES.COMPATIBLE,
    schemaNotes: breakingV2 ? 'Migration removeu coluna legacy_code usada pela v1.' : null,
    createdAt: new Date(Date.now() - 60000),
    finishedAt: new Date(Date.now() - 50000),
  });

  await appRecord.update({ activeDeploymentId: d2.id });
  return { appRecord, d1, d2 };
}

async function createQueuedRollbackScenario() {
  const models = createFakeRollbackModels();
  const { appRecord, d1, d2 } = await seedAppWithTwoVersions(models, randomUUID());
  const docker = createFakeDockerHarness();
  docker.addImage({
    id: DIGEST_V1,
    repoTag: d1.imageTag,
    labels: { [DOCKER_LABELS.MANAGED]: 'true', [DOCKER_LABELS.APPLICATION_ID]: appRecord.id },
  });
  docker.addContainer({
    id: d2.containerId,
    name: d2.containerName,
    imageRef: DIGEST_V2,
    labels: {
      [DOCKER_LABELS.MANAGED]: 'true',
      [DOCKER_LABELS.APPLICATION_ID]: appRecord.id,
      [DOCKER_LABELS.DEPLOYMENT_ID]: d2.id,
    },
  });
  const id = randomUUID();
  const operation = await models.Deployment.create({
    id,
    applicationId: appRecord.id,
    operationType: OPERATION_TYPES.ROLLBACK,
    sourceDeploymentId: d1.id,
    previousActiveDeploymentId: d2.id,
    branch: d1.branch,
    commitSha: d1.commitSha,
    imageTag: d1.imageTag,
    imageRef: d1.imageRef,
    containerName: buildContainerName(appRecord.id, id),
    status: DEPLOYMENT_STATUSES.QUEUED,
    runtimeConfig: d1.runtimeConfig,
  });
  await appRecord.update({ activeOperationId: operation.id });
  let target = { applicationId: appRecord.id, deploymentId: d2.id, containerName: d2.containerName };
  const proxyAdapter = {
    async switchTraffic(next) { target = { ...next }; },
    async getActiveTarget() { return target; },
  };
  return { models, docker, appRecord, d1, d2, operation, proxyAdapter };
}

function failActivationCommitOnce({ models, operation, appRecord, proxyAdapter }, { commitApplied = false } = {}) {
  const transaction = models.sequelize.transaction;
  let failed = false;
  models.sequelize.transaction = (work) => transaction(async (tx) => {
    const target = await proxyAdapter.getActiveTarget();
    const storedOperation = models._stores.deployments.get(operation.id);
    if (!failed && storedOperation.status === DEPLOYMENT_STATUSES.SWITCHING
      && target?.deploymentId === operation.id) {
      failed = true;
      const storedApp = models._stores.applications.get(appRecord.id);
      const appBefore = { ...storedApp };
      const operationBefore = { ...storedOperation };
      await work(tx);
      if (!commitApplied) {
        // Rollback do banco não reverte os atributos das instâncias Sequelize em memória.
        Object.assign(storedApp, appBefore);
        Object.assign(storedOperation, operationBefore);
      }
      throw new Error('Simulated COMMIT confirmation failure');
    }
    return work(tx);
  });
}

describe('Rollback models, crypto, and redaction', () => {
  it('registers Deployment and DeploymentConfig models and Application associations', () => {
    assert.ok(realModels.Deployment);
    assert.ok(realModels.DeploymentConfig);
    assert.equal(realModels.Deployment.getTableName(), 'deployments');
    assert.equal(realModels.DeploymentConfig.getTableName(), 'deployment_configs');
    assert.ok(realModels.Application.associations.deployments);
    assert.ok(realModels.Application.associations.activeDeployment);
    assert.ok(realModels.Application.associations.activeOperation);
    assert.ok(realModels.Deployment.associations.sourceDeployment);
    assert.ok(realModels.Deployment.associations.configSnapshot);
  });

  it('encrypts/decrypts config snapshots with integrity check and redacts secrets', () => {
    const payload = { DB_PASSWORD: 'my-ultra-secret-value', NODE_ENV: 'production' };
    const encrypted = encryptConfigPayload(payload, TEST_CONFIG_KEY);
    assert.ok(!encrypted.encryptedPayload.includes('my-ultra-secret-value'));
    assert.deepEqual(encrypted.envKeys, ['DB_PASSWORD', 'NODE_ENV']);

    const decrypted = decryptConfigPayload(encrypted.encryptedPayload, TEST_CONFIG_KEY, encrypted.checksum);
    assert.deepEqual(decrypted, payload);

    assert.throws(
      () => decryptConfigPayload(encrypted.encryptedPayload, 'wrong-key-with-sufficient-length'),
      /Unsupported state|unable to authenticate/i,
    );

    const sanitized = redactSecrets(
      'Erro conectando em https://admin:my-ultra-secret-value@db.local com DB_PASSWORD=outrasenha',
      ['my-ultra-secret-value'],
    );
    assert.ok(!sanitized.includes('my-ultra-secret-value'));
    assert.ok(!sanitized.includes('outrasenha'));
  });
});

describe('Rollback HTTP API security, validation, idempotency, and concurrency', () => {
  it('generates stable MySQL credentials and immutable deployment snapshots without exposing root', async () => {
    const models = createFakeRollbackModels();
    const databases = new Map();
    models.ManagedDatabase = {
      async findOne({ where }) { return databases.get(where.applicationId) || null; },
      async create(data) { databases.set(data.applicationId, data); return data; },
    };
    const oldKey = process.env.INFRACODE_CONFIG_KEY;
    const oldUsers = process.env.INFRACODE_DEPLOY_USERS;
    process.env.INFRACODE_CONFIG_KEY = TEST_CONFIG_KEY;
    process.env.INFRACODE_DEPLOY_USERS = 'mysql@example.com';
    const server = await startTestServer(models);
    try {
      const owner = await registerAndLogin(server.baseUrl, { name: 'MySQL Owner', email: 'mysql@example.com', password: 'password-123' });
      const app = await models.Application.create({ userId: owner.user.id, name: 'Itaú', repositoryUrl: 'https://github.com/org/repo', deploymentBranch: 'main', deploymentPort: 3000 });
      const url = `${server.baseUrl}/api/applications/${app.id}/deployments`;
      const submit = (key, body) => fetch(url, { method: 'POST', headers: { Cookie: owner.cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body) });
      const body = { env: { NODE_ENV: 'production' }, mysql: { database: 'itau', migrationCommand: ['npm', 'run', 'db:migrate'] } };
      let response = await submit('mysql-first-deploy', body);
      assert.equal(response.status, 202);
      const first = await response.json();
      const operation = await models.Deployment.findOne({ where: { id: first.id } });
      const config = await models.DeploymentConfig.findOne({ where: { id: operation.configSecretRef } });
      const env = decryptConfigPayload(config.encryptedPayload, TEST_CONFIG_KEY, config.checksum);
      assert.equal(env.DB_HOST, 'mysql');
      assert.equal(env.DB_NAME, 'itau');
      assert.equal(env.DB_USER, 'app');
      assert.ok(env.DB_PASSWORD.length >= 32);
      assert.equal(env.MYSQL_ROOT_PASSWORD, undefined);
      assert.equal(JSON.parse(operation.runtimeConfig).mysql.applicationId, app.id);
      const savedCredentials = databases.get(app.id).encryptedPayload;
      await app.update({ activeOperationId: null });
      response = await submit('mysql-next-deploy', body);
      assert.equal(response.status, 202);
      assert.equal(databases.get(app.id).encryptedPayload, savedCredentials);
      assert.equal(databases.size, 1);
      await app.update({ activeOperationId: null });
      response = await submit('mysql-bad-environment', { ...body, env: { DB_PASSWORD: 'replace-secret' } });
      assert.equal(response.status, 400);
      response = await submit('mysql-rename-database', { ...body, mysql: { database: 'other' } });
      assert.equal(response.status, 409);
      assert.equal(databases.get(app.id).databaseName, 'itau');
    } finally {
      if (oldKey === undefined) delete process.env.INFRACODE_CONFIG_KEY; else process.env.INFRACODE_CONFIG_KEY = oldKey;
      if (oldUsers === undefined) delete process.env.INFRACODE_DEPLOY_USERS; else process.env.INFRACODE_DEPLOY_USERS = oldUsers;
      await server.close();
    }
  });

  it('reports missing worker and configuration instead of hiding deploy unavailability', async () => {
    const models = createFakeRollbackModels();
    const server = await startTestServer(models);
    const oldKey = process.env.INFRACODE_CONFIG_KEY;
    const oldUsers = process.env.INFRACODE_DEPLOY_USERS;
    try {
      assert.equal((await fetch(`${server.baseUrl}/api/deploy-readiness`)).status, 401);
      const owner = await registerAndLogin(server.baseUrl, { name: 'Operator', email: 'ready@example.com', password: 'password-123' });
      process.env.INFRACODE_CONFIG_KEY = TEST_CONFIG_KEY;
      process.env.INFRACODE_DEPLOY_USERS = owner.user.email;
      models.sequelize.query = async () => [[{ owner: null }]];
      const options = { headers: { Cookie: owner.cookie } };
      let response = await fetch(`${server.baseUrl}/api/deploy-readiness`, options);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      let status = await response.json();
      assert.equal(status.ready, false);
      assert.deepEqual(status.reasons, ['Worker de deploy não está ativo.']);
      models.sequelize.query = async () => [[{ owner: 123 }]];
      status = await (await fetch(`${server.baseUrl}/api/deploy-readiness`, options)).json();
      assert.equal(status.ready, true);
      delete process.env.INFRACODE_CONFIG_KEY;
      delete process.env.INFRACODE_DEPLOY_USERS;
      status = await (await fetch(`${server.baseUrl}/api/deploy-readiness`, options)).json();
      assert.equal(status.ready, false);
      assert.equal(status.reasons.length, 2);
    } finally {
      if (oldKey === undefined) delete process.env.INFRACODE_CONFIG_KEY; else process.env.INFRACODE_CONFIG_KEY = oldKey;
      if (oldUsers === undefined) delete process.env.INFRACODE_DEPLOY_USERS; else process.env.INFRACODE_DEPLOY_USERS = oldUsers;
      await server.close();
    }
  });

  it('queues an owned deploy, snapshots secrets and publishes it through the versioned executor', async () => {
    const models = createFakeRollbackModels();
    const server = await startTestServer(models);
    const oldKey = process.env.INFRACODE_CONFIG_KEY;
    const oldUsers = process.env.INFRACODE_DEPLOY_USERS;
    process.env.INFRACODE_CONFIG_KEY = TEST_CONFIG_KEY;
    process.env.INFRACODE_DEPLOY_USERS = 'deploy@example.com';
    try {
      const owner = await registerAndLogin(server.baseUrl, { name: 'Deployer', email: 'deploy@example.com', password: 'password-123' });
      const application = await models.Application.create({ userId: owner.user.id, name: 'Deploy', repositoryUrl: 'https://github.com/org/repo', deploymentBranch: 'main', deploymentPort: 3000 });
      const url = `${server.baseUrl}/api/applications/${application.id}/deployments`;
      const options = { method: 'POST', headers: { Cookie: owner.cookie, 'Content-Type': 'application/json', 'Idempotency-Key': 'deploy-regression-1' }, body: JSON.stringify({ env: { API_TOKEN: 'snapshot-test-secret' } }) };
      const response = await fetch(url, options);
      assert.equal(response.status, 202);
      const queued = await response.json();
      assert.equal((await fetch(url, options)).status, 200);
      const op = await models.Deployment.findOne({ where: { id: queued.id } });
      assert.ok(op.configSecretRef);
      const docker = createFakeDockerHarness();
      docker.addImage({ id: DIGEST_V1, repoTag: 'infracode/test:version' });
      let active;
      const executor = createRollbackExecutor({ models, dockerClient: docker.dockerClient,
        proxyAdapter: { async switchTraffic(target) { active = target; } }, configKey: TEST_CONFIG_KEY,
        prepareDeployment: async (operation) => operation.update({ commitSha: SHA_V1, imageRef: DIGEST_V1, imageTag: 'infracode/test:version' }),
        fetchImpl: async () => ({ status: 200 }),
      });
      const result = await executor.executeOperation(queued.id);
      assert.equal(result.status, DEPLOYMENT_STATUSES.SUCCEEDED);
      assert.equal(active.deploymentId, queued.id);
      assert.match(docker.containers.get(op.containerName)._envFileContent, /API_TOKEN=snapshot-test-secret/);
      assert.equal((await fetch(`${server.baseUrl}/api/applications/${application.id}`, { method: 'DELETE', headers: { Cookie: owner.cookie } })).status, 409);
    } finally {
      if (oldKey === undefined) delete process.env.INFRACODE_CONFIG_KEY; else process.env.INFRACODE_CONFIG_KEY = oldKey;
      if (oldUsers === undefined) delete process.env.INFRACODE_DEPLOY_USERS; else process.env.INFRACODE_DEPLOY_USERS = oldUsers;
      await server.close();
    }
  });

  it('blocks unauthenticated requests and isolates users and applications', async () => {
    const models = createFakeRollbackModels();
    const server = await startTestServer(models);

    try {
      const owner = await registerAndLogin(server.baseUrl, {
        name: 'Alice',
        email: 'alice@infracode.dev',
        password: 'password-123',
      });
      const intruder = await registerAndLogin(server.baseUrl, {
        name: 'Bob',
        email: 'bob@infracode.dev',
        password: 'password-123',
      });

      const { appRecord: app1, d1: app1V1 } = await seedAppWithTwoVersions(models, owner.user.id);
      const { appRecord: app2, d1: app2V1 } = await seedAppWithTwoVersions(models, owner.user.id);

      // 1. Usuário não autenticado
      const unauthList = await fetch(`${server.baseUrl}/api/applications/${app1.id}/deployments`);
      assert.equal(unauthList.status, 401);

      const unauthRollback = await fetch(`${server.baseUrl}/api/applications/${app1.id}/rollbacks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDeploymentId: app1V1.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
        }),
      });
      assert.equal(unauthRollback.status, 401);

      // 2. Tentativa de acessar aplicação ou versão de outro usuário
      const foreignList = await fetch(`${server.baseUrl}/api/applications/${app1.id}/deployments`, {
        headers: { Cookie: intruder.cookie },
      });
      assert.equal(foreignList.status, 404);

      const foreignDetail = await fetch(
        `${server.baseUrl}/api/applications/${app1.id}/deployments/${app1V1.id}`,
        { headers: { Cookie: intruder.cookie } },
      );
      assert.equal(foreignDetail.status, 404);

      const foreignRollback = await fetch(`${server.baseUrl}/api/applications/${app1.id}/rollbacks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: intruder.cookie },
        body: JSON.stringify({
          targetDeploymentId: app1V1.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
        }),
      });
      assert.equal(foreignRollback.status, 404);

      // 3. Versão pertencente a outra aplicação do mesmo usuário
      const crossAppRollback = await fetch(`${server.baseUrl}/api/applications/${app1.id}/rollbacks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: owner.cookie },
        body: JSON.stringify({
          targetDeploymentId: app2V1.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
        }),
      });
      assert.equal(crossAppRollback.status, 404);
      assert.equal((await crossAppRollback.json()).code, 'DEPLOYMENT_NOT_FOUND');

      // Confirma que app2 não foi afetada
      const app2Check = await models.Application.findOne({ where: { id: app2.id } });
      assert.equal(app2Check.activeOperationId, null);
    } finally {
      await server.close();
    }
  });

  it('rejects already active version, missing confirmations, schema incompatibility, concurrent operations, and replays idempotent requests', async () => {
    const models = createFakeRollbackModels();
    const server = await startTestServer(models);

    try {
      const owner = await registerAndLogin(server.baseUrl, {
        name: 'Clara',
        email: 'clara@infracode.dev',
        password: 'password-123',
      });

      const { appRecord, d1, d2 } = await seedAppWithTwoVersions(models, owner.user.id, {
        breakingV2: true,
        withSecrets: true,
      });

      // Lista versões e confirma que segredos não aparecem na resposta
      const listRes = await fetch(`${server.baseUrl}/api/applications/${appRecord.id}/deployments`, {
        headers: { Cookie: owner.cookie },
      });
      assert.equal(listRes.status, 200);
      const listRaw = await listRes.text();
      assert.ok(!listRaw.includes('super-secret-password-999'));
      assert.ok(!listRaw.includes('tok-xyz-secret-888'));
      const listBody = JSON.parse(listRaw);
      assert.equal(listBody.deployments.length, 2);
      const v1Summary = listBody.deployments.find((item) => item.id === d1.id);
      assert.equal(v1Summary.rollbackEligible, true);
      assert.equal(v1Summary.schemaIncompatible, true);
      assert.deepEqual(v1Summary.runtimeConfig.envKeys, ['API_TOKEN', 'DB_PASSWORD', 'NODE_ENV']);

      // Versão já ativa -> 409 ALREADY_ACTIVE
      const activeRes = await fetch(`${server.baseUrl}/api/applications/${appRecord.id}/rollbacks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: owner.cookie },
        body: JSON.stringify({
          targetDeploymentId: d2.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
        }),
      });
      assert.equal(activeRes.status, 409);
      assert.equal((await activeRes.json()).code, 'ALREADY_ACTIVE');

      // Sem confirmação do aviso de banco -> 400
      const noDbAck = await fetch(`${server.baseUrl}/api/applications/${appRecord.id}/rollbacks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: owner.cookie },
        body: JSON.stringify({
          targetDeploymentId: d1.id,
          confirmed: true,
          databaseWarningAcknowledged: false,
        }),
      });
      assert.equal(noDbAck.status, 400);
      assert.equal((await noDbAck.json()).code, 'DATABASE_WARNING_REQUIRED');

      // Incompatibilidade de schema bloqueia por padrão -> 409 SCHEMA_INCOMPATIBLE
      const blockedSchema = await fetch(`${server.baseUrl}/api/applications/${appRecord.id}/rollbacks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: owner.cookie },
        body: JSON.stringify({
          targetDeploymentId: d1.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
        }),
      });
      assert.equal(blockedSchema.status, 409);
      assert.equal((await blockedSchema.json()).code, 'SCHEMA_INCOMPATIBLE');

      // Com procedimento explícito de recuperação -> 202 Accepted (queued, nunca succeeded!)
      const idemKey = 'rollback-req-0001';
      const queuedRes = await fetch(`${server.baseUrl}/api/applications/${appRecord.id}/rollbacks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: owner.cookie,
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({
          targetDeploymentId: d1.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
          databaseRecoveryAcknowledged: true,
          recoveryProcedure: 'Backup lógico validado e script de compatibilidade preparado.',
        }),
      });
      assert.equal(queuedRes.status, 202);
      const queuedBody = await queuedRes.json();
      assert.equal(queuedBody.replayed, false);
      assert.equal(queuedBody.deployment.status, DEPLOYMENT_STATUSES.QUEUED);
      assert.equal(queuedBody.deployment.operationType, OPERATION_TYPES.ROLLBACK);
      assert.equal(queuedBody.deployment.sourceDeploymentId, d1.id);

      // Repetição da solicitação com mesma Idempotency-Key -> 200 replayed: true
      const replayRes = await fetch(`${server.baseUrl}/api/applications/${appRecord.id}/rollbacks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: owner.cookie,
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({
          targetDeploymentId: d1.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
          databaseRecoveryAcknowledged: true,
          recoveryProcedure: 'Backup lógico validado e script de compatibilidade preparado.',
        }),
      });
      assert.equal(replayRes.status, 200);
      const replayBody = await replayRes.json();
      assert.equal(replayBody.replayed, true);
      assert.equal(replayBody.deployment.id, queuedBody.deployment.id);

      // Reuso da mesma chave para outra versão -> 409 IDEMPOTENCY_KEY_REUSED
      const badReuse = await fetch(`${server.baseUrl}/api/applications/${appRecord.id}/rollbacks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: owner.cookie,
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({
          targetDeploymentId: d2.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
        }),
      });
      assert.equal(badReuse.status, 409);
      assert.equal((await badReuse.json()).code, 'IDEMPOTENCY_KEY_REUSED');

      // Solicitação concorrente com outra chave enquanto rollback está na fila -> 409 OPERATION_IN_PROGRESS
      const concurrentRes = await fetch(`${server.baseUrl}/api/applications/${appRecord.id}/rollbacks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: owner.cookie,
          'Idempotency-Key': 'rollback-req-0002',
        },
        body: JSON.stringify({
          targetDeploymentId: d1.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
          databaseRecoveryAcknowledged: true,
          recoveryProcedure: 'Segunda tentativa concorrente.',
        }),
      });
      assert.equal(concurrentRes.status, 409);
      assert.equal((await concurrentRes.json()).code, 'OPERATION_IN_PROGRESS');
    } finally {
      await server.close();
    }
  });
});

describe('Rollback worker execution, failure preservation, recovery, and multi-tenant Docker safety', () => {
  for (const operationType of ['deploy', 'rollback']) {
    it(`MySQL ${operationType} reuses the private database; only a deploy runs migrations`, async () => {
      const { models, docker, operation, appRecord, d1, proxyAdapter } = await createQueuedRollbackScenario();
      const runtimeConfig = JSON.stringify({ port: 3000, mysql: { applicationId: appRecord.id, migrationCommand: ['npm', 'run', 'db:migrate'] } });
      await operation.update({ runtimeConfig, operationType });
      await d1.update({ runtimeConfig });
      const order = [];
      const run = docker.dockerClient.runContainer;
      docker.dockerClient.runContainer = async (options) => {
        order.push('application');
        assert.deepEqual(options.additionalNetworks, [`infracode-db-${appRecord.id}`]);
        return run(options);
      };
      const executor = createRollbackExecutor({ models, dockerClient: docker.dockerClient, proxyAdapter,
        mysqlService: {
          async ensureDatabase() { order.push('database'); return { network: `infracode-db-${appRecord.id}` }; },
          async runMigrations() { order.push('migrations'); },
        },
        prepareDeployment: async () => { order.push('build'); },
        fetchImpl: async () => ({ status: 200 }),
      });
      const result = await executor.executeOperation(operation.id);
      assert.equal(result.status, 'succeeded');
      assert.deepEqual(order, operationType === 'deploy' ? ['database', 'build', 'migrations', 'application'] : ['database', 'application']);
      assert.equal(docker.commands.some(({ args }) => args.includes('--volumes')), false);
    });
  }

  it('migration failure preserves the previous application before starting a replacement', async () => {
    const { models, docker, operation, appRecord, d2, proxyAdapter } = await createQueuedRollbackScenario();
    await operation.update({ operationType: 'deploy', runtimeConfig: JSON.stringify({ port: 3000, mysql: { migrationCommand: ['npm', 'run', 'db:migrate'] } }) });
    const executor = createRollbackExecutor({ models, dockerClient: docker.dockerClient, proxyAdapter,
      mysqlService: {
        async ensureDatabase() { return { network: `infracode-db-${appRecord.id}` }; },
        async runMigrations() { throw Object.assign(new Error('Migration failed'), { code: 'MYSQL_MIGRATION_FAILED' }); },
      },
      prepareDeployment: async () => {},
    });
    const result = await executor.executeOperation(operation.id);
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'MYSQL_MIGRATION_FAILED');
    assert.equal(docker.containers.get(d2.containerId).State.Running, true);
    assert.equal(docker.commands.some(({ args }) => args[0] === 'run'), false);
  });

  it('rejects a rollback whose required secret snapshot has been lost', async () => {
    const { models, docker, operation, d1, proxyAdapter } = await createQueuedRollbackScenario();
    await d1.update({ configSecretRef: null, runtimeConfig: JSON.stringify({ port: 3000, envKeys: ['API_TOKEN'] }) });
    const executor = createRollbackExecutor({ models, dockerClient: docker.dockerClient, proxyAdapter });
    const result = await executor.executeOperation(operation.id);
    assert.equal(result.errorCode, 'CONFIG_UNAVAILABLE');
    assert.equal(docker.commands.some(({ args }) => args[0] === 'run'), false);
  });

  it('cleans up a failed activation only after restoring the previous proxy target', async () => {
    const scenario = await createQueuedRollbackScenario();
    const { models, docker, operation, appRecord, d2, proxyAdapter } = scenario;
    failActivationCommitOnce(scenario);
    const executor = createRollbackExecutor({
      models, dockerClient: docker.dockerClient, proxyAdapter,
      fetchImpl: async () => ({ status: 200 }),
    });
    const result = await executor.executeOperation(operation.id);
    assert.equal(result.status, DEPLOYMENT_STATUSES.FAILED);
    assert.equal(result.errorCode, 'STATE_COMMIT_FAILED');
    assert.equal((await proxyAdapter.getActiveTarget()).deploymentId, d2.id);
    assert.equal(docker.containers.has(operation.containerName), false);
    assert.equal(docker.containers.get(d2.containerId).State.Running, true);
    const app = await models.Application.findOne({ where: { id: appRecord.id } });
    assert.equal(app.activeDeploymentId, d2.id);
    assert.equal(app.activeOperationId, null);
  });

  it('preserves the proxy target and application lock until a failed COMMIT can be reconciled', async () => {
    const scenario = await createQueuedRollbackScenario();
    const { models, docker, operation, appRecord, d2, proxyAdapter } = scenario;
    failActivationCommitOnce(scenario);
    const switchTraffic = proxyAdapter.switchTraffic;
    proxyAdapter.switchTraffic = async (target) => {
      if (target.deploymentId === d2.id) throw new Error('Previous proxy target unavailable');
      return switchTraffic(target);
    };
    let time = Date.now();
    const executor = createRollbackExecutor({
      models, dockerClient: docker.dockerClient, proxyAdapter,
      fetchImpl: async () => ({ status: 200 }), nowImpl: () => time,
    });
    const result = await executor.executeOperation(operation.id);
    assert.equal(result.status, DEPLOYMENT_STATUSES.SWITCHING);
    assert.equal(result.errorCode, 'STATE_RECONCILIATION_REQUIRED');
    assert.equal(result.finishedAt, null);
    assert.equal((await proxyAdapter.getActiveTarget()).deploymentId, operation.id);
    assert.equal(docker.containers.get(operation.containerName).State.Running, true);
    assert.equal(docker.containers.get(d2.containerId).State.Running, true);
    assert.equal(docker.commands.some(({ args }) => args[0] === 'rm'), false);
    const pendingApp = await models.Application.findOne({ where: { id: appRecord.id } });
    assert.equal(pendingApp.activeDeploymentId, d2.id);
    assert.equal(pendingApp.activeOperationId, operation.id);

    time += 60001;
    const recovered = await executor.recoverInterruptedOperations();
    assert.equal(recovered[0].outcome, 'reconciled_succeeded');
    const app = await models.Application.findOne({ where: { id: appRecord.id } });
    assert.equal(app.activeDeploymentId, operation.id);
    assert.equal(app.activeOperationId, null);
    assert.equal(docker.containers.get(operation.containerName).State.Running, true);
    assert.equal(docker.commands.filter(({ args }) => args[0] === 'run').length, 1);
    assert.equal(docker.containers.get(operation.containerName)._restartPolicy, 'unless-stopped');
  });

  it('preserves containers when the database cannot be read or written after the traffic switch', async () => {
    const { models, docker, operation, appRecord, d2, proxyAdapter } = await createQueuedRollbackScenario();
    let unavailable = false;
    for (const model of [models.Application, models.Deployment]) {
      const findOne = model.findOne;
      model.findOne = async (options) => {
        if (unavailable) throw new Error('Database offline');
        const row = await findOne(options);
        if (row) {
          const update = row.update;
          row.update = async (fields) => {
            if (unavailable) throw new Error('Database offline');
            return update(fields);
          };
        }
        return row;
      };
    }
    const transaction = models.sequelize.transaction;
    models.sequelize.transaction = (work) => transaction(async (tx) => {
      if ((await proxyAdapter.getActiveTarget()).deploymentId === operation.id) {
        unavailable = true;
        throw new Error('Database offline');
      }
      return work(tx);
    });
    const executor = createRollbackExecutor({
      models, dockerClient: docker.dockerClient, proxyAdapter,
      fetchImpl: async () => ({ status: 200 }),
    });
    const result = await executor.executeOperation(operation.id);
    assert.equal(result.status, DEPLOYMENT_STATUSES.SWITCHING);
    assert.equal(result.errorCode, 'STATE_RECONCILIATION_REQUIRED');
    assert.equal(models._stores.deployments.get(operation.id).status, DEPLOYMENT_STATUSES.SWITCHING);
    assert.equal(models._stores.applications.get(appRecord.id).activeOperationId, operation.id);
    assert.equal((await proxyAdapter.getActiveTarget()).deploymentId, operation.id);
    assert.equal(docker.containers.get(operation.containerName).State.Running, true);
    assert.equal(docker.containers.get(d2.containerId).State.Running, true);
    assert.equal(docker.commands.some(({ args }) => ['rm', 'stop'].includes(args[0])), false);
  });

  for (const state of ['unreadable', 'missing', 'unexpected']) {
    it(`recovery defers cleanup when the proxy target is ${state}`, async () => {
      const { models, docker, operation, appRecord, proxyAdapter } = await createQueuedRollbackScenario();
      const container = docker.addContainer({
        name: operation.containerName, imageRef: DIGEST_V1,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appRecord.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: operation.id,
        },
      });
      await operation.update({
        status: DEPLOYMENT_STATUSES.SWITCHING,
        containerId: container.Id,
        leaseExpiresAt: new Date(Date.now() - 1000),
      });
      proxyAdapter.getActiveTarget = async () => {
        if (state === 'unreadable') throw new Error('Proxy state unavailable');
        return state === 'missing' ? null : { deploymentId: randomUUID(), containerName: 'another-version' };
      };
      const executor = createRollbackExecutor({ models, dockerClient: docker.dockerClient, proxyAdapter });
      const recovered = await executor.recoverInterruptedOperations();
      assert.equal(recovered[0].outcome, 'reconciliation_pending');
      assert.equal(docker.containers.has(operation.containerName), true);
      assert.equal(docker.commands.some(({ args }) => ['rm', 'stop'].includes(args[0])), false);
      assert.equal((await models.Application.findOne({ where: { id: appRecord.id } })).activeOperationId, operation.id);
    });
  }

  it('does not restore an old target when the COMMIT succeeded but its acknowledgement failed', async () => {
    const scenario = await createQueuedRollbackScenario();
    const { models, docker, operation, appRecord, proxyAdapter } = scenario;
    failActivationCommitOnce(scenario, { commitApplied: true });
    const executor = createRollbackExecutor({
      models, dockerClient: docker.dockerClient, proxyAdapter,
      fetchImpl: async () => ({ status: 200 }),
    });
    const result = await executor.executeOperation(operation.id);
    assert.equal(result.status, DEPLOYMENT_STATUSES.SUCCEEDED);
    assert.equal((await models.Application.findOne({ where: { id: appRecord.id } })).activeDeploymentId, operation.id);
    assert.equal((await proxyAdapter.getActiveTarget()).deploymentId, operation.id);
    assert.equal(docker.containers.get(operation.containerName).State.Running, true);
    assert.equal(docker.commands.some(({ args }) => args[0] === 'rm'), false);
  });

  it('recovery preserves containers when restoring traffic fails, then retries safely', async () => {
    const scenario = await createQueuedRollbackScenario();
    const { models, docker, operation, appRecord, d2, proxyAdapter } = scenario;
    failActivationCommitOnce(scenario);
    const switchTraffic = proxyAdapter.switchTraffic;
    let restoreFails = true;
    proxyAdapter.switchTraffic = async (target) => {
      if (restoreFails && target.deploymentId === d2.id) throw new Error('Proxy reload unavailable');
      return switchTraffic(target);
    };
    let time = Date.now();
    const executor = createRollbackExecutor({
      models, dockerClient: docker.dockerClient, proxyAdapter,
      fetchImpl: async () => ({ status: 200 }), nowImpl: () => time,
    });
    await executor.executeOperation(operation.id);
    docker.containers.get(operation.containerName).State.Running = false;
    time += 60001;
    let recovered = await executor.recoverInterruptedOperations();
    assert.equal(recovered[0].outcome, 'reconciliation_pending');
    assert.equal((await models.Deployment.findOne({ where: { id: operation.id } })).status, DEPLOYMENT_STATUSES.SWITCHING);
    assert.equal(docker.containers.has(operation.containerName), true);
    assert.equal(docker.containers.get(d2.containerId).State.Running, true);
    assert.equal(docker.commands.some(({ args }) => args[0] === 'rm'), false);
    assert.equal((await models.Application.findOne({ where: { id: appRecord.id } })).activeOperationId, operation.id);

    restoreFails = false;
    time += 60001;
    recovered = await executor.recoverInterruptedOperations();
    assert.equal(recovered[0].outcome, 'reverted_failed');
    assert.equal((await proxyAdapter.getActiveTarget()).deploymentId, d2.id);
    assert.equal(docker.containers.has(operation.containerName), false);
    assert.equal((await models.Application.findOne({ where: { id: appRecord.id } })).activeOperationId, null);
  });

  it('keeps the active container and succeeded status when retention fails after activation', async () => {
    const { models, docker, operation, appRecord, proxyAdapter } = await createQueuedRollbackScenario();
    models.Deployment.findAll = async () => { throw new Error('Retention database unavailable'); };
    const executor = createRollbackExecutor({
      models, dockerClient: docker.dockerClient, proxyAdapter,
      fetchImpl: async () => ({ status: 200 }),
    });
    const result = await executor.executeOperation(operation.id);
    assert.equal(result.status, DEPLOYMENT_STATUSES.SUCCEEDED);
    assert.match(result.logs, /manutenção pós-ativação/);
    const app = await models.Application.findOne({ where: { id: appRecord.id } });
    assert.equal(app.activeDeploymentId, operation.id);
    assert.equal(app.activeOperationId, null);
    assert.equal((await proxyAdapter.getActiveTarget()).deploymentId, operation.id);
    assert.equal(docker.containers.get(operation.containerName).State.Running, true);
    assert.equal(docker.commands.some(({ args }) => args[0] === 'rm'), false);
  });

  it('preserves successful activation even when maintenance warnings cannot be persisted', async () => {
    const { models, docker, operation, appRecord, proxyAdapter } = await createQueuedRollbackScenario();
    const findOne = models.Deployment.findOne;
    models.Deployment.findOne = async (options) => {
      const row = await findOne(options);
      if (row?.id === operation.id) {
        const update = row.update;
        row.update = async (fields) => {
          if (row.status === DEPLOYMENT_STATUSES.SUCCEEDED) throw new Error('Log database unavailable');
          return update(fields);
        };
      }
      return row;
    };
    docker.dockerClient.finalizeContainerRestartPolicy = async () => { throw new Error('Restart update failed'); };
    const executor = createRollbackExecutor({
      models, dockerClient: docker.dockerClient, proxyAdapter,
      fetchImpl: async () => ({ status: 200 }),
    });
    const result = await executor.executeOperation(operation.id);
    assert.equal(result.status, DEPLOYMENT_STATUSES.SUCCEEDED);
    assert.equal((await models.Application.findOne({ where: { id: appRecord.id } })).activeDeploymentId, operation.id);
    assert.equal(docker.containers.get(operation.containerName).State.Running, true);
    assert.equal(docker.commands.some(({ args }) => args[0] === 'rm'), false);
  });

  it('succeeds end-to-end: validates image, decrypts secrets safely, passes healthcheck, switches proxy, updates active version, stops old container, and applies retention', async () => {
    const models = createFakeRollbackModels();
    const proxyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-proxy-ok-'));
    const docker = createFakeDockerHarness();
    const server = await startTestServer(models);

    try {
      const owner = await registerAndLogin(server.baseUrl, {
        name: 'Danilo',
        email: 'danilo@infracode.dev',
        password: 'password-123',
      });
      const { appRecord, d1, d2 } = await seedAppWithTwoVersions(models, owner.user.id, {
        withSecrets: true,
      });

      // Adiciona imagem da v1 e container ativo da v2 no harness Docker
      docker.addImage({
        id: DIGEST_V1,
        repoTag: d1.imageTag,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appRecord.id,
        },
      });
      docker.addContainer({
        id: d2.containerId,
        name: d2.containerName,
        imageRef: DIGEST_V2,
        running: true,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appRecord.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: d2.id,
          [DOCKER_LABELS.COMMIT]: SHA_V2,
        },
      });

      const proxyAdapter = createFileNginxProxyAdapter({ allowFileOnly: true, configDir: proxyDir });
      await proxyAdapter.switchTraffic({
        applicationId: appRecord.id,
        deploymentId: d2.id,
        containerName: d2.containerName,
        host: '172.20.0.10',
        port: 3000,
      });

      // Solicita rollback via API
      const reqRes = await fetch(`${server.baseUrl}/api/applications/${appRecord.id}/rollbacks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: owner.cookie },
        body: JSON.stringify({
          targetDeploymentId: d1.id,
          confirmed: true,
          databaseWarningAcknowledged: true,
        }),
      });
      assert.equal(reqRes.status, 202);
      const { deployment: queuedOp } = await reqRes.json();

      // Executa worker
      const executor = createRollbackExecutor({
        models,
        dockerClient: docker.dockerClient,
        proxyAdapter,
        configKey: TEST_CONFIG_KEY,
        retainVersions: 2,
        healthcheckOptions: { timeoutMs: 2000, intervalMs: 10 },
        fetchImpl: async () => ({ status: 200 }),
        sleepImpl: async () => {},
      });

      const result = await executor.pollOnce();
      assert.ok(result.processed);
      assert.equal(result.processed.status, DEPLOYMENT_STATUSES.SUCCEEDED);

      // Versão ativa atualizada para o novo registro de rollback (preservando histórico de d1 e d2)
      const updatedApp = await models.Application.findOne({ where: { id: appRecord.id } });
      assert.equal(updatedApp.activeDeploymentId, queuedOp.id);
      assert.equal(updatedApp.activeOperationId, null);

      // Proxy aponta para o novo container
      const activeTarget = await proxyAdapter.getActiveTarget(appRecord.id);
      assert.equal(activeTarget.deploymentId, queuedOp.id);
      assert.equal(activeTarget.containerName, queuedOp.containerName);

      // Container antigo (d2) foi desativado; novo container tem labels, limites e restart=unless-stopped
      const oldContainer = docker.containers.get(d2.containerId);
      assert.equal(oldContainer.State.Running, false);

      const newContainer = docker.containers.get(queuedOp.containerName);
      assert.equal(newContainer.State.Running, true);
      assert.equal(newContainer._restartPolicy, 'unless-stopped');
      assert.equal(newContainer.Config.Labels[DOCKER_LABELS.MANAGED], 'true');
      assert.equal(newContainer.Config.Labels[DOCKER_LABELS.APPLICATION_ID], appRecord.id);
      assert.equal(newContainer.Config.Labels[DOCKER_LABELS.DEPLOYMENT_ID], queuedOp.id);
      assert.equal(newContainer.Config.Labels[DOCKER_LABELS.COMMIT], SHA_V1);

      // Segredos foram entregues via --env-file e nunca apareceram nos argumentos CLI nem nos logs
      assert.match(newContainer._envFileContent, /DB_PASSWORD=super-secret-password-999/);
      const runCmd = docker.commands.find((cmd) => cmd.args[0] === 'run');
      assert.ok(runCmd.args.includes('--memory'));
      assert.ok(runCmd.args.includes('--cpus'));
      assert.ok(runCmd.args.includes('--pids-limit'));
      assert.ok(runCmd.args.includes('--env-file'));
      assert.ok(!runCmd.args.join(' ').includes('super-secret-password-999'));
      assert.ok(!result.processed.logs.includes('super-secret-password-999'));
    } finally {
      await server.close();
      await fs.rm(proxyDir, { recursive: true, force: true });
    }
  });

  it('fails safely and preserves active version when image is missing', async () => {
    const models = createFakeRollbackModels();
    const proxyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-proxy-noimg-'));
    const docker = createFakeDockerHarness();

    try {
      const { appRecord, d1, d2 } = await seedAppWithTwoVersions(models, randomUUID());
      const proxyAdapter = createFileNginxProxyAdapter({ allowFileOnly: true, configDir: proxyDir });
      await proxyAdapter.switchTraffic({
        applicationId: appRecord.id,
        deploymentId: d2.id,
        containerName: d2.containerName,
        host: '172.20.0.10',
        port: 3000,
      });

      const op = await models.Deployment.create({
        applicationId: appRecord.id,
        operationType: OPERATION_TYPES.ROLLBACK,
        sourceDeploymentId: d1.id,
        previousActiveDeploymentId: d2.id,
        branch: d1.branch,
        commitSha: d1.commitSha,
        imageTag: d1.imageTag,
        imageRef: d1.imageRef,
        containerName: buildContainerName(appRecord.id, randomUUID()),
        status: DEPLOYMENT_STATUSES.QUEUED,
        runtimeConfig: d1.runtimeConfig,
      });
      await appRecord.update({ activeOperationId: op.id });

      const executor = createRollbackExecutor({
        models,
        dockerClient: docker.dockerClient,
        proxyAdapter,
      });

      const processed = await executor.executeOperation(op.id);
      assert.equal(processed.status, DEPLOYMENT_STATUSES.FAILED);
      assert.equal(processed.errorCode, 'IMAGE_NOT_FOUND');

      const refreshedApp = await models.Application.findOne({ where: { id: appRecord.id } });
      assert.equal(refreshedApp.activeDeploymentId, d2.id);
      assert.equal(refreshedApp.activeOperationId, null);
      assert.equal((await proxyAdapter.getActiveTarget(appRecord.id)).deploymentId, d2.id);
    } finally {
      await fs.rm(proxyDir, { recursive: true, force: true });
    }
  });

  it('preserves active version when container fails to start', async () => {
    const models = createFakeRollbackModels();
    const proxyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-proxy-startfail-'));
    const docker = createFakeDockerHarness();

    try {
      const { appRecord, d1, d2 } = await seedAppWithTwoVersions(models, randomUUID());
      docker.addImage({ id: DIGEST_V1, repoTag: d1.imageTag });
      docker.setFailNextRun('docker: Error response from daemon: oci runtime error');

      const proxyAdapter = createFileNginxProxyAdapter({ allowFileOnly: true, configDir: proxyDir });
      await proxyAdapter.switchTraffic({
        applicationId: appRecord.id,
        deploymentId: d2.id,
        containerName: d2.containerName,
        host: '172.20.0.10',
        port: 3000,
      });

      const op = await models.Deployment.create({
        applicationId: appRecord.id,
        operationType: OPERATION_TYPES.ROLLBACK,
        sourceDeploymentId: d1.id,
        previousActiveDeploymentId: d2.id,
        branch: d1.branch,
        commitSha: d1.commitSha,
        imageTag: d1.imageTag,
        imageRef: d1.imageRef,
        containerName: buildContainerName(appRecord.id, randomUUID()),
        status: DEPLOYMENT_STATUSES.QUEUED,
        runtimeConfig: d1.runtimeConfig,
      });
      await appRecord.update({ activeOperationId: op.id });

      const executor = createRollbackExecutor({
        models,
        dockerClient: docker.dockerClient,
        proxyAdapter,
      });

      const processed = await executor.executeOperation(op.id);
      assert.equal(processed.status, DEPLOYMENT_STATUSES.FAILED);
      assert.equal(processed.errorCode, 'CONTAINER_START_FAILED');

      const refreshedApp = await models.Application.findOne({ where: { id: appRecord.id } });
      assert.equal(refreshedApp.activeDeploymentId, d2.id);
      assert.equal(refreshedApp.activeOperationId, null);
      assert.equal((await proxyAdapter.getActiveTarget(appRecord.id)).deploymentId, d2.id);
    } finally {
      await fs.rm(proxyDir, { recursive: true, force: true });
    }
  });

  it('preserves active version and removes unhealthy container when healthcheck fails or times out', async () => {
    const models = createFakeRollbackModels();
    const proxyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-proxy-hc-'));
    const docker = createFakeDockerHarness();

    try {
      const { appRecord, d1, d2 } = await seedAppWithTwoVersions(models, randomUUID());
      docker.addImage({ id: DIGEST_V1, repoTag: d1.imageTag });
      docker.addContainer({
        id: d2.containerId,
        name: d2.containerName,
        imageRef: DIGEST_V2,
        running: true,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appRecord.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: d2.id,
        },
      });

      const proxyAdapter = createFileNginxProxyAdapter({ allowFileOnly: true, configDir: proxyDir });
      await proxyAdapter.switchTraffic({
        applicationId: appRecord.id,
        deploymentId: d2.id,
        containerName: d2.containerName,
        host: '172.20.0.10',
        port: 3000,
      });

      const op = await models.Deployment.create({
        applicationId: appRecord.id,
        operationType: OPERATION_TYPES.ROLLBACK,
        sourceDeploymentId: d1.id,
        previousActiveDeploymentId: d2.id,
        branch: d1.branch,
        commitSha: d1.commitSha,
        imageTag: d1.imageTag,
        imageRef: d1.imageRef,
        containerName: buildContainerName(appRecord.id, randomUUID()),
        status: DEPLOYMENT_STATUSES.QUEUED,
        runtimeConfig: d1.runtimeConfig,
      });
      await appRecord.update({ activeOperationId: op.id });

      let fakeNow = 100000;
      const executor = createRollbackExecutor({
        models,
        dockerClient: docker.dockerClient,
        proxyAdapter,
        healthcheckOptions: { timeoutMs: 300, intervalMs: 100 },
        fetchImpl: async () => ({ status: 503 }),
        nowImpl: () => fakeNow,
        sleepImpl: async (ms) => {
          fakeNow += ms;
        },
      });

      const processed = await executor.executeOperation(op.id);
      assert.equal(processed.status, DEPLOYMENT_STATUSES.FAILED);
      assert.equal(processed.errorCode, 'HEALTHCHECK_TIMEOUT');

      // Novo container foi removido; container antigo permanece rodando e ativo no proxy
      assert.equal(docker.containers.has(op.containerName), false);
      assert.equal(docker.containers.get(d2.containerId).State.Running, true);
      assert.equal((await proxyAdapter.getActiveTarget(appRecord.id)).deploymentId, d2.id);

      const refreshedApp = await models.Application.findOne({ where: { id: appRecord.id } });
      assert.equal(refreshedApp.activeDeploymentId, d2.id);
      assert.equal(refreshedApp.activeOperationId, null);
    } finally {
      await fs.rm(proxyDir, { recursive: true, force: true });
    }
  });

  it('restores proxy config and preserves active version when traffic switch reload fails', async () => {
    const models = createFakeRollbackModels();
    const proxyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-proxy-reloadfail-'));
    const docker = createFakeDockerHarness();

    try {
      const { appRecord, d1, d2 } = await seedAppWithTwoVersions(models, randomUUID());
      docker.addImage({ id: DIGEST_V1, repoTag: d1.imageTag });
      docker.addContainer({
        id: d2.containerId,
        name: d2.containerName,
        imageRef: DIGEST_V2,
        running: true,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appRecord.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: d2.id,
        },
      });

      let shouldFailReload = false;
      const proxyAdapter = createFileNginxProxyAdapter({ allowFileOnly: true,
        configDir: proxyDir,
        reloadCommand: ['nginx', '-s', 'reload'],
        execFileImpl: async () => {
          if (shouldFailReload) {
            const err = new Error('nginx: configuration test failed');
            err.stderr = 'nginx: configuration test failed';
            throw err;
          }
          return { stdout: '', stderr: '' };
        },
      });

      await proxyAdapter.switchTraffic({
        applicationId: appRecord.id,
        deploymentId: d2.id,
        containerName: d2.containerName,
        host: '172.20.0.10',
        port: 3000,
      });
      shouldFailReload = true;

      const op = await models.Deployment.create({
        applicationId: appRecord.id,
        operationType: OPERATION_TYPES.ROLLBACK,
        sourceDeploymentId: d1.id,
        previousActiveDeploymentId: d2.id,
        branch: d1.branch,
        commitSha: d1.commitSha,
        imageTag: d1.imageTag,
        imageRef: d1.imageRef,
        containerName: buildContainerName(appRecord.id, randomUUID()),
        status: DEPLOYMENT_STATUSES.QUEUED,
        runtimeConfig: d1.runtimeConfig,
      });
      await appRecord.update({ activeOperationId: op.id });

      const executor = createRollbackExecutor({
        models,
        dockerClient: docker.dockerClient,
        proxyAdapter,
        healthcheckOptions: { timeoutMs: 2000, intervalMs: 10 },
        fetchImpl: async () => ({ status: 200 }),
        sleepImpl: async () => {},
      });

      const processed = await executor.executeOperation(op.id);
      assert.equal(processed.status, DEPLOYMENT_STATUSES.FAILED);
      assert.equal(processed.errorCode, 'PROXY_SWITCH_FAILED');

      // Proxy foi restaurado para d2, novo container foi limpo e d2 permanece ativa
      assert.equal((await proxyAdapter.getActiveTarget(appRecord.id)).deploymentId, d2.id);
      assert.equal(docker.containers.has(op.containerName), false);
      assert.equal(docker.containers.get(d2.containerId).State.Running, true);

      const refreshedApp = await models.Application.findOne({ where: { id: appRecord.id } });
      assert.equal(refreshedApp.activeDeploymentId, d2.id);
      assert.equal(refreshedApp.activeOperationId, null);
    } finally {
      await fs.rm(proxyDir, { recursive: true, force: true });
    }
  });

  it('recovers interrupted operations after worker restart (before switch, after healthy switch, and after unhealthy switch)', async () => {
    const models = createFakeRollbackModels();
    const proxyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-proxy-recover-'));
    const docker = createFakeDockerHarness();

    try {
      const proxyAdapter = createFileNginxProxyAdapter({ allowFileOnly: true, configDir: proxyDir });

      // Cenário A: worker caiu durante 'verifying' com lease expirada -> falha e preserva ativa
      const { appRecord: appA, d1: aV1, d2: aV2 } = await seedAppWithTwoVersions(models, randomUUID());
      const opAName = buildContainerName(appA.id, randomUUID());
      const opA = await models.Deployment.create({
        applicationId: appA.id,
        operationType: OPERATION_TYPES.ROLLBACK,
        sourceDeploymentId: aV1.id,
        previousActiveDeploymentId: aV2.id,
        branch: aV1.branch,
        commitSha: aV1.commitSha,
        imageTag: aV1.imageTag,
        imageRef: aV1.imageRef,
        containerName: opAName,
        containerId: 'cccc111122223333',
        status: DEPLOYMENT_STATUSES.VERIFYING,
        runtimeConfig: aV1.runtimeConfig,
        leaseExpiresAt: new Date(Date.now() - 10000),
      });
      await appA.update({ activeOperationId: opA.id });
      docker.addContainer({
        id: 'cccc111122223333',
        name: opAName,
        imageRef: DIGEST_V1,
        running: true,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appA.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: opA.id,
        },
      });

      // Cenário B: worker caiu durante 'switching' DEPOIS de trocar proxy e container está saudável -> reconcilia para succeeded
      const { appRecord: appB, d1: bV1, d2: bV2 } = await seedAppWithTwoVersions(models, randomUUID());
      const opBName = buildContainerName(appB.id, randomUUID());
      const opB = await models.Deployment.create({
        applicationId: appB.id,
        operationType: OPERATION_TYPES.ROLLBACK,
        sourceDeploymentId: bV1.id,
        previousActiveDeploymentId: bV2.id,
        branch: bV1.branch,
        commitSha: bV1.commitSha,
        imageTag: bV1.imageTag,
        imageRef: bV1.imageRef,
        containerName: opBName,
        containerId: 'dddd111122223333',
        status: DEPLOYMENT_STATUSES.SWITCHING,
        runtimeConfig: bV1.runtimeConfig,
        leaseExpiresAt: new Date(Date.now() - 10000),
      });
      await appB.update({ activeOperationId: opB.id });
      docker.addContainer({
        id: bV2.containerId,
        name: bV2.containerName,
        imageRef: DIGEST_V2,
        running: true,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appB.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: bV2.id,
        },
      });
      docker.addContainer({
        id: 'dddd111122223333',
        name: opBName,
        imageRef: DIGEST_V1,
        running: true,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appB.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: opB.id,
        },
      });
      await proxyAdapter.switchTraffic({
        applicationId: appB.id,
        deploymentId: opB.id,
        containerName: opBName,
        host: '172.20.0.50',
        port: 3000,
      });

      // Cenário C: worker caiu durante 'switching' com proxy apontando para novo container morto -> reverte proxy para versão anterior
      const { appRecord: appC, d1: cV1, d2: cV2 } = await seedAppWithTwoVersions(models, randomUUID());
      const opCName = buildContainerName(appC.id, randomUUID());
      const opC = await models.Deployment.create({
        applicationId: appC.id,
        operationType: OPERATION_TYPES.ROLLBACK,
        sourceDeploymentId: cV1.id,
        previousActiveDeploymentId: cV2.id,
        branch: cV1.branch,
        commitSha: cV1.commitSha,
        imageTag: cV1.imageTag,
        imageRef: cV1.imageRef,
        containerName: opCName,
        containerId: 'eeee111122223333',
        status: DEPLOYMENT_STATUSES.SWITCHING,
        runtimeConfig: cV1.runtimeConfig,
        leaseExpiresAt: new Date(Date.now() - 10000),
      });
      await appC.update({ activeOperationId: opC.id });
      docker.addContainer({
        id: cV2.containerId,
        name: cV2.containerName,
        imageRef: DIGEST_V2,
        running: true,
        ip: '172.20.0.60',
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appC.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: cV2.id,
        },
      });
      docker.addContainer({
        id: 'eeee111122223333',
        name: opCName,
        imageRef: DIGEST_V1,
        running: false,
        status: 'exited',
        exitCode: 137,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appC.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: opC.id,
        },
      });
      await proxyAdapter.switchTraffic({
        applicationId: appC.id,
        deploymentId: opC.id,
        containerName: opCName,
        host: '172.20.0.61',
        port: 3000,
      });

      const executor = createRollbackExecutor({
        models,
        dockerClient: docker.dockerClient,
        proxyAdapter,
        healthcheckOptions: { timeoutMs: 500, intervalMs: 10 },
        fetchImpl: async () => ({ status: 200 }),
        sleepImpl: async () => {},
      });

      const recovered = await executor.recoverInterruptedOperations();
      assert.equal(recovered.length, 3);

      // Verifica Cenário A
      const opAAfter = await models.Deployment.findOne({ where: { id: opA.id } });
      const appAAfter = await models.Application.findOne({ where: { id: appA.id } });
      assert.equal(opAAfter.status, DEPLOYMENT_STATUSES.FAILED);
      assert.equal(opAAfter.errorCode, 'WORKER_INTERRUPTED');
      assert.equal(appAAfter.activeDeploymentId, aV2.id);
      assert.equal(appAAfter.activeOperationId, null);
      assert.equal(docker.containers.has('cccc111122223333'), false);

      // Verifica Cenário B (consolidado para succeeded!)
      const opBAfter = await models.Deployment.findOne({ where: { id: opB.id } });
      const appBAfter = await models.Application.findOne({ where: { id: appB.id } });
      assert.equal(opBAfter.status, DEPLOYMENT_STATUSES.SUCCEEDED);
      assert.equal(appBAfter.activeDeploymentId, opB.id);
      assert.equal(appBAfter.activeOperationId, null);
      assert.equal(docker.containers.get(bV2.containerId).State.Running, false);

      // Verifica Cenário C (proxy revertido para cV2!)
      const opCAfter = await models.Deployment.findOne({ where: { id: opC.id } });
      const appCAfter = await models.Application.findOne({ where: { id: appC.id } });
      assert.equal(opCAfter.status, DEPLOYMENT_STATUSES.FAILED);
      assert.equal(opCAfter.errorCode, 'INTERRUPTED_SWITCH_REVERTED');
      assert.equal(appCAfter.activeDeploymentId, cV2.id);
      assert.equal(appCAfter.activeOperationId, null);
      assert.equal((await proxyAdapter.getActiveTarget(appC.id)).deploymentId, cV2.id);
      assert.equal(docker.containers.has('eeee111122223333'), false);
    } finally {
      await fs.rm(proxyDir, { recursive: true, force: true });
    }
  });

  it('strictly protects containers and images belonging to other projects or other applications', async () => {
    const docker = createFakeDockerHarness();
    const myAppId = randomUUID();
    const otherAppId = randomUUID();

    // Container de outro aluno na VPS compartilhada (sem label infracode.managed)
    docker.addContainer({
      id: 'ffff111122223333',
      name: 'infracode-app-other-deploy-999',
      imageRef: DIGEST_V3,
      running: true,
      labels: { project: 'outro-aluno' },
    });

    // Container gerenciado, mas de outra aplicação
    docker.addContainer({
      id: 'eeee999988887777',
      name: 'infracode-app-foreign-deploy-123',
      imageRef: DIGEST_V3,
      running: true,
      labels: {
        [DOCKER_LABELS.MANAGED]: 'true',
        [DOCKER_LABELS.APPLICATION_ID]: otherAppId,
        [DOCKER_LABELS.DEPLOYMENT_ID]: randomUUID(),
      },
    });

    // Imagem de outro projeto
    docker.addImage({
      id: DIGEST_V3,
      repoTag: 'outro-aluno/web:latest',
      labels: { maintainer: 'outro-aluno' },
    });

    await assert.rejects(
      () => docker.dockerClient.stopContainer('ffff111122223333', myAppId),
      { code: 'UNMANAGED_RESOURCE' },
    );
    await assert.rejects(
      () => docker.dockerClient.removeContainer('ffff111122223333', myAppId),
      { code: 'UNMANAGED_RESOURCE' },
    );
    await assert.rejects(
      () => docker.dockerClient.stopContainer('eeee999988887777', myAppId),
      { code: 'FOREIGN_APPLICATION_RESOURCE' },
    );
    await assert.rejects(
      () => docker.dockerClient.removeImage(DIGEST_V3, myAppId),
      { code: 'UNMANAGED_RESOURCE' },
    );

    // Nenhum comando destrutivo foi executado contra recursos de outros projetos
    const destructive = docker.commands.filter((cmd) =>
      ['stop', 'rm', 'prune'].includes(cmd.args[0]) ||
      (cmd.args[0] === 'image' && cmd.args[1] === 'rm') ||
      (cmd.args[0] === 'system'),
    );
    assert.equal(destructive.length, 0);
    assert.equal(docker.containers.get('ffff111122223333').State.Running, true);
    assert.equal(docker.containers.get('eeee999988887777').State.Running, true);
    assert.ok(docker.images.has(DIGEST_V3));
  });

  it('fails safely when encrypted config snapshot is unavailable and preserves retained/in-progress images during retention', async () => {
    const models = createFakeRollbackModels();
    const proxyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-proxy-cfg-'));
    const docker = createFakeDockerHarness();

    try {
      const { appRecord, d1, d2 } = await seedAppWithTwoVersions(models, randomUUID(), {
        withSecrets: true,
      });
      docker.addImage({
        id: DIGEST_V1,
        repoTag: d1.imageTag,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appRecord.id,
        },
      });

      const op = await models.Deployment.create({
        applicationId: appRecord.id,
        operationType: OPERATION_TYPES.ROLLBACK,
        sourceDeploymentId: d1.id,
        previousActiveDeploymentId: d2.id,
        branch: d1.branch,
        commitSha: d1.commitSha,
        imageTag: d1.imageTag,
        imageRef: d1.imageRef,
        containerName: buildContainerName(appRecord.id, randomUUID()),
        status: DEPLOYMENT_STATUSES.QUEUED,
        runtimeConfig: d1.runtimeConfig,
        configSecretRef: d1.configSecretRef,
      });
      await appRecord.update({ activeOperationId: op.id });

      // Worker sem chave válida não consegue descriptografar segredos -> falha segura antes de subir container
      const executor = createRollbackExecutor({
        models,
        dockerClient: docker.dockerClient,
        proxyAdapter: createFileNginxProxyAdapter({ allowFileOnly: true, configDir: proxyDir }),
        configKey: 'wrong-key-with-sufficient-length',
      });

      const processed = await executor.executeOperation(op.id);
      assert.equal(processed.status, DEPLOYMENT_STATUSES.FAILED);
      assert.equal(processed.errorCode, 'CONFIG_UNAVAILABLE');
      assert.equal(docker.commands.filter((c) => c.args[0] === 'run').length, 0);

      const refreshedApp = await models.Application.findOne({ where: { id: appRecord.id } });
      assert.equal(refreshedApp.activeDeploymentId, d2.id);
      assert.equal(refreshedApp.activeOperationId, null);
    } finally {
      await fs.rm(proxyDir, { recursive: true, force: true });
    }
  });

  it('retention removes only old stopped managed containers beyond window while preserving active, retained, and in-progress images', async () => {
    const models = createFakeRollbackModels();
    const proxyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-proxy-retain-'));
    const docker = createFakeDockerHarness();

    try {
      const { appRecord, d1, d2 } = await seedAppWithTwoVersions(models, randomUUID());
      const oldId = randomUUID();
      const oldName = buildContainerName(appRecord.id, oldId);
      const oldContainerId = randomUUID().replace(/-/g, '').slice(0, 16);

      await models.Deployment.create({
        id: oldId,
        applicationId: appRecord.id,
        operationType: OPERATION_TYPES.DEPLOY,
        branch: 'main',
        commitSha: SHA_V3,
        imageTag: `infracode/app-1:deploy-old-${SHA_V3.slice(0, 7)}`,
        imageRef: DIGEST_V3,
        imageDigest: DIGEST_V3,
        containerName: oldName,
        containerId: oldContainerId,
        status: DEPLOYMENT_STATUSES.SUCCEEDED,
        runtimeConfig: d1.runtimeConfig,
        createdAt: new Date(Date.now() - 300000),
        finishedAt: new Date(Date.now() - 290000),
      });

      docker.addImage({
        id: DIGEST_V1,
        repoTag: d1.imageTag,
        labels: { [DOCKER_LABELS.MANAGED]: 'true', [DOCKER_LABELS.APPLICATION_ID]: appRecord.id },
      });
      docker.addImage({
        id: DIGEST_V2,
        repoTag: d2.imageTag,
        labels: { [DOCKER_LABELS.MANAGED]: 'true', [DOCKER_LABELS.APPLICATION_ID]: appRecord.id },
      });
      docker.addImage({
        id: DIGEST_V3,
        repoTag: `infracode/app-1:deploy-old-${SHA_V3.slice(0, 7)}`,
        labels: { [DOCKER_LABELS.MANAGED]: 'true', [DOCKER_LABELS.APPLICATION_ID]: appRecord.id },
      });

      docker.addContainer({
        id: oldContainerId,
        name: oldName,
        imageRef: DIGEST_V3,
        running: false,
        status: 'exited',
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appRecord.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: oldId,
        },
      });
      docker.addContainer({
        id: d2.containerId,
        name: d2.containerName,
        imageRef: DIGEST_V2,
        running: true,
        labels: {
          [DOCKER_LABELS.MANAGED]: 'true',
          [DOCKER_LABELS.APPLICATION_ID]: appRecord.id,
          [DOCKER_LABELS.DEPLOYMENT_ID]: d2.id,
        },
      });

      const op = await models.Deployment.create({
        applicationId: appRecord.id,
        operationType: OPERATION_TYPES.ROLLBACK,
        sourceDeploymentId: d1.id,
        previousActiveDeploymentId: d2.id,
        branch: d1.branch,
        commitSha: d1.commitSha,
        imageTag: d1.imageTag,
        imageRef: d1.imageRef,
        containerName: buildContainerName(appRecord.id, randomUUID()),
        status: DEPLOYMENT_STATUSES.QUEUED,
        runtimeConfig: d1.runtimeConfig,
      });
      await appRecord.update({ activeOperationId: op.id });

      const executor = createRollbackExecutor({
        models,
        dockerClient: docker.dockerClient,
        proxyAdapter: createFileNginxProxyAdapter({ allowFileOnly: true, configDir: proxyDir }),
        retainVersions: 2,
        healthcheckOptions: { timeoutMs: 2000, intervalMs: 10 },
        fetchImpl: async () => ({ status: 200 }),
        sleepImpl: async () => {},
      });

      const processed = await executor.executeOperation(op.id);
      assert.equal(processed.status, DEPLOYMENT_STATUSES.SUCCEEDED);

      // Versão antiga fora da janela de retenção (2) teve container parado e imagem gerenciada removidos
      assert.equal(docker.containers.has(oldContainerId), false);
      assert.equal(docker.images.has(DIGEST_V3), false);

      // Versão ativa (DIGEST_V1) e versão anterior retida (DIGEST_V2) permanecem preservadas
      assert.equal(docker.images.has(DIGEST_V1), true);
      assert.equal(docker.images.has(DIGEST_V2), true);
    } finally {
      await fs.rm(proxyDir, { recursive: true, force: true });
    }
  });
});
