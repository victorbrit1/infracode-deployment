import mysql from 'mysql2/promise';
import { getDbConfig, loadEnv } from './env.mjs';

const VALID_DB_NAME = /^[A-Za-z0-9_]+$/;

function toDate(value) {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value : new Date(value);
}

function toTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function normalizeUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    password_hash: row.password_hash,
    created_at: toTimestamp(row.created_at),
    updated_at: toTimestamp(row.updated_at),
    last_login_at: toTimestamp(row.last_login_at),
  };
}

function normalizeSessionRow(row) {
  if (!row) return null;
  return {
    session_id: row.session_id,
    expires_at: toTimestamp(row.expires_at),
    id: row.id,
    name: row.name,
    email: row.email,
    created_at: toTimestamp(row.created_at),
    last_login_at: toTimestamp(row.last_login_at),
  };
}

export async function ensureMySqlSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id CHAR(36) NOT NULL,
      name VARCHAR(80) NOT NULL,
      email VARCHAR(254) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      last_login_at DATETIME(3) NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_users_email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS sessions (
      id CHAR(36) NOT NULL,
      user_id CHAR(36) NOT NULL,
      token_hash CHAR(64) NOT NULL,
      user_agent VARCHAR(300) NULL,
      ip_address VARCHAR(100) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      last_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      expires_at DATETIME(3) NOT NULL,
      revoked_at DATETIME(3) NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_sessions_token_hash (token_hash),
      KEY idx_sessions_user_id (user_id),
      KEY idx_sessions_expires_at (expires_at),
      CONSTRAINT fk_sessions_user
        FOREIGN KEY (user_id) REFERENCES users (id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS login_events (
      id CHAR(36) NOT NULL,
      user_id CHAR(36) NULL,
      email VARCHAR(254) NOT NULL,
      success TINYINT(1) NOT NULL,
      reason VARCHAR(50) NULL,
      ip_address VARCHAR(100) NULL,
      user_agent VARCHAR(300) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (id),
      KEY idx_login_events_email (email),
      KEY idx_login_events_user_id (user_id),
      KEY idx_login_events_created_at (created_at),
      CONSTRAINT fk_login_events_user
        FOREIGN KEY (user_id) REFERENCES users (id)
        ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

export function createMySqlAdapter(pool, config = {}) {
  return {
    dialect: 'mysql',
    config: {
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
    },

    async findUserByEmail(email) {
      const [rows] = await pool.execute(
        `SELECT id, name, email, password_hash, created_at, updated_at, last_login_at
         FROM users
         WHERE email = ?
         LIMIT 1`,
        [email],
      );
      return normalizeUserRow(rows[0]);
    },

    async insertUser({ id, name, email, passwordHash, createdAt, updatedAt, lastLoginAt }) {
      await pool.execute(
        `INSERT INTO users (id, name, email, password_hash, created_at, updated_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, name, email, passwordHash, toDate(createdAt), toDate(updatedAt), toDate(lastLoginAt)],
      );
    },

    async updateUserLastLogin(userId, now) {
      const date = toDate(now);
      await pool.execute(
        `UPDATE users
         SET last_login_at = ?, updated_at = ?
         WHERE id = ?`,
        [date, date, userId],
      );
    },

    async insertSession({ id, userId, tokenHash, userAgent, ipAddress, createdAt, lastSeenAt, expiresAt }) {
      await pool.execute(
        `INSERT INTO sessions (id, user_id, token_hash, user_agent, ip_address, created_at, last_seen_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [id, userId, tokenHash, userAgent, ipAddress, toDate(createdAt), toDate(lastSeenAt), toDate(expiresAt)],
      );
    },

    async findActiveSession(tokenHash, now) {
      const [rows] = await pool.execute(
        `SELECT
           s.id AS session_id,
           s.expires_at AS expires_at,
           u.id AS id,
           u.name AS name,
           u.email AS email,
           u.created_at AS created_at,
           u.last_login_at AS last_login_at
         FROM sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?
           AND s.revoked_at IS NULL
           AND s.expires_at > ?
         LIMIT 1`,
        [tokenHash, toDate(now)],
      );
      return normalizeSessionRow(rows[0]);
    },

    async touchSession(sessionId, now) {
      await pool.execute(
        `UPDATE sessions
         SET last_seen_at = ?
         WHERE id = ?`,
        [toDate(now), sessionId],
      );
    },

    async revokeSession(tokenHash, now) {
      const [result] = await pool.execute(
        `UPDATE sessions
         SET revoked_at = ?
         WHERE token_hash = ? AND revoked_at IS NULL`,
        [toDate(now), tokenHash],
      );
      return Number(result?.affectedRows || 0) > 0;
    },

    async pruneExpiredSessions(now) {
      await pool.execute(
        `DELETE FROM sessions
         WHERE expires_at <= ?`,
        [toDate(now)],
      );
    },

    async insertLoginEvent({ id, userId, email, success, reason, ipAddress, userAgent, createdAt }) {
      await pool.execute(
        `INSERT INTO login_events (id, user_id, email, success, reason, ip_address, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, userId, email, success ? 1 : 0, reason, ipAddress, userAgent, toDate(createdAt)],
      );
    },

    async listLoginEvents(userId, limit) {
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
      const [rows] = await pool.query(
        `SELECT id, email, success, reason, ip_address, user_agent, created_at
         FROM login_events
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
        [userId, safeLimit],
      );
      return rows.map((row) => ({
        id: row.id,
        email: row.email,
        success: Boolean(row.success),
        reason: row.reason,
        ipAddress: row.ip_address,
        userAgent: row.user_agent,
        createdAt: toTimestamp(row.created_at),
      }));
    },

    async ping() {
      await pool.query('SELECT 1');
    },

    async close() {
      await pool.end();
    },
  };
}

export async function createDatabase(overrides = {}) {
  loadEnv();
  const config = getDbConfig(overrides);

  if (!config.user) {
    throw new Error('DB_USER não configurado. Defina as credenciais do MySQL no arquivo .env.');
  }
  if (!VALID_DB_NAME.test(config.database)) {
    throw new Error(`Nome de banco inválido em DB_NAME: "${config.database}". Use apenas letras, números e underline.`);
  }

  const connectionOptions = {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    timezone: 'Z',
    allowPublicKeyRetrieval: config.allowPublicKeyRetrieval,
    ...(config.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
  };

  // Tenta criar o schema automaticamente caso o usuário possua permissão (ex.: root).
  // Se o usuário tiver acesso restrito apenas ao schema já criado pelo database/schema.sql,
  // prossegue diretamente para a conexão no banco configurado.
  let bootstrapConnection;
  try {
    bootstrapConnection = await mysql.createConnection(connectionOptions);
    await bootstrapConnection.query(
      `CREATE DATABASE IF NOT EXISTS \`${config.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } catch (error) {
    if (error?.code !== 'ER_DBACCESS_DENIED_ERROR' && error?.code !== 'ER_SPECIFIC_ACCESS_DENIED_ERROR') {
      throw error;
    }
  } finally {
    if (bootstrapConnection) {
      await bootstrapConnection.end().catch(() => {});
    }
  }

  const pool = mysql.createPool({
    ...connectionOptions,
    database: config.database,
    waitForConnections: true,
    connectionLimit: 10,
  });

  try {
    await ensureMySqlSchema(pool);
  } catch (error) {
    await pool.end().catch(() => {});
    throw error;
  }

  return createMySqlAdapter(pool, config);
}
