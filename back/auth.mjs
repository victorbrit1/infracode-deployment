import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);

export const SESSION_COOKIE_NAME = 'infracode_session';
export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const REMEMBER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const DEMO_USER = Object.freeze({
  name: 'Conta demo',
  email: 'demo@infracode.dev',
  password: 'infracode-demo',
});

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const DUMMY_SALT = '00000000000000000000000000000000';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
  }
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derivedKey = await scrypt(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS);
  return `scrypt$${salt}$${Buffer.from(derivedKey).toString('hex')}`;
}

export async function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;

  const [, salt, expectedHex] = parts;
  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length !== SCRYPT_KEY_LENGTH) return false;

  const derived = Buffer.from(await scrypt(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS));
  return timingSafeEqual(derived, expected);
}

export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function generateSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function parseCookies(cookieHeader) {
  const cookies = new Map();
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!key) continue;
    try {
      cookies.set(key, decodeURIComponent(value));
    } catch {
      cookies.set(key, value);
    }
  }
  return cookies;
}

export function serializeSessionCookie(token, maxAgeSeconds, { secure = false, persistent = true } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (persistent) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
  }
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function serializeClearSessionCookie({ secure = false } = {}) {
  return serializeSessionCookie('', 0, { secure, persistent: true });
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeName(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function isDuplicateError(error) {
  return (
    error?.code === 'ER_DUP_ENTRY' ||
    error?.errno === 1062 ||
    String(error?.message || '').includes('UNIQUE')
  );
}

function toPublicUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at ?? null,
  };
}

export function createAuthService(
  database,
  { sessionTtlMs = DEFAULT_SESSION_TTL_MS, rememberSessionTtlMs = REMEMBER_SESSION_TTL_MS } = {},
) {
  async function recordLoginEvent({
    userId = null,
    email,
    success,
    reason,
    ipAddress = null,
    userAgent = null,
    now = Date.now(),
  }) {
    await database.insertLoginEvent({
      id: randomUUID(),
      userId,
      email,
      success,
      reason,
      ipAddress: ipAddress ? String(ipAddress).slice(0, 100) : null,
      userAgent: userAgent ? String(userAgent).slice(0, 300) : null,
      createdAt: now,
    });
  }

  async function createSessionForUser(userId, { remember = true, ipAddress = null, userAgent = null, now = Date.now() } = {}) {
    const ttlMs = remember ? rememberSessionTtlMs : sessionTtlMs;
    const token = generateSessionToken();
    const tokenHash = hashToken(token);
    const expiresAt = now + ttlMs;

    await database.insertSession({
      id: randomUUID(),
      userId,
      tokenHash,
      userAgent: userAgent ? String(userAgent).slice(0, 300) : null,
      ipAddress: ipAddress ? String(ipAddress).slice(0, 100) : null,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
    });

    await database.pruneExpiredSessions(now);

    return {
      sessionToken: token,
      expiresAt,
      maxAgeSeconds: Math.floor(ttlMs / 1000),
      persistent: Boolean(remember),
    };
  }

  async function ensureDemoUser() {
    const existing = await database.findUserByEmail(DEMO_USER.email);
    if (existing) return toPublicUser(existing);

    const now = Date.now();
    const id = randomUUID();
    const passwordHash = await hashPassword(DEMO_USER.password);

    try {
      await database.insertUser({
        id,
        name: DEMO_USER.name,
        email: DEMO_USER.email,
        passwordHash,
        createdAt: now,
        updatedAt: now,
        lastLoginAt: null,
      });
    } catch (error) {
      if (isDuplicateError(error)) {
        const concurrent = await database.findUserByEmail(DEMO_USER.email);
        if (concurrent) return toPublicUser(concurrent);
      }
      throw error;
    }

    return {
      id,
      name: DEMO_USER.name,
      email: DEMO_USER.email,
      createdAt: now,
      lastLoginAt: null,
    };
  }

  async function register({ name, email, password, remember = true, ipAddress = null, userAgent = null }) {
    const normalizedName = normalizeName(name);
    const normalizedEmail = normalizeEmail(email);

    if (normalizedName.length < 2 || normalizedName.length > 80) {
      throw new AuthError(400, 'Informe um nome com entre 2 e 80 caracteres.');
    }
    if (!normalizedEmail || normalizedEmail.length > 254 || !EMAIL_PATTERN.test(normalizedEmail)) {
      throw new AuthError(400, 'Informe um endereço de e-mail válido.');
    }
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
      throw new AuthError(400, 'A senha deve ter entre 6 e 128 caracteres.');
    }

    const existing = await database.findUserByEmail(normalizedEmail);
    if (existing) {
      throw new AuthError(409, 'Já existe uma conta cadastrada com este e-mail.');
    }

    const now = Date.now();
    const id = randomUUID();
    const passwordHash = await hashPassword(password);

    try {
      await database.insertUser({
        id,
        name: normalizedName,
        email: normalizedEmail,
        passwordHash,
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
      });
    } catch (error) {
      if (isDuplicateError(error)) {
        throw new AuthError(409, 'Já existe uma conta cadastrada com este e-mail.');
      }
      throw error;
    }

    const session = await createSessionForUser(id, { remember, ipAddress, userAgent, now });
    await recordLoginEvent({
      userId: id,
      email: normalizedEmail,
      success: true,
      reason: 'register',
      ipAddress,
      userAgent,
      now,
    });

    return {
      user: {
        id,
        name: normalizedName,
        email: normalizedEmail,
        createdAt: now,
        lastLoginAt: now,
      },
      ...session,
    };
  }

  async function login({ email, password, remember = true, ipAddress = null, userAgent = null }) {
    const normalizedEmail = normalizeEmail(email);

    if (!normalizedEmail || !EMAIL_PATTERN.test(normalizedEmail) || typeof password !== 'string' || !password) {
      throw new AuthError(400, 'Informe e-mail e senha para entrar.');
    }

    const now = Date.now();
    const userRow = await database.findUserByEmail(normalizedEmail);

    if (!userRow) {
      await scrypt(password, DUMMY_SALT, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS);
      await recordLoginEvent({
        userId: null,
        email: normalizedEmail,
        success: false,
        reason: 'user_not_found',
        ipAddress,
        userAgent,
        now,
      });
      throw new AuthError(401, 'E-mail ou senha inválidos.');
    }

    const validPassword = await verifyPassword(password, userRow.password_hash);
    if (!validPassword) {
      await recordLoginEvent({
        userId: userRow.id,
        email: normalizedEmail,
        success: false,
        reason: 'invalid_password',
        ipAddress,
        userAgent,
        now,
      });
      throw new AuthError(401, 'E-mail ou senha inválidos.');
    }

    await database.updateUserLastLogin(userRow.id, now);
    const session = await createSessionForUser(userRow.id, { remember, ipAddress, userAgent, now });
    await recordLoginEvent({
      userId: userRow.id,
      email: normalizedEmail,
      success: true,
      reason: 'login',
      ipAddress,
      userAgent,
      now,
    });

    return {
      user: toPublicUser({ ...userRow, last_login_at: now }),
      ...session,
    };
  }

  async function getSession(sessionToken) {
    if (!sessionToken || typeof sessionToken !== 'string') return null;

    const now = Date.now();
    const row = await database.findActiveSession(hashToken(sessionToken), now);
    if (!row) return null;

    await database.touchSession(row.session_id, now);
    return {
      sessionId: row.session_id,
      expiresAt: row.expires_at,
      user: toPublicUser(row),
    };
  }

  async function logout(sessionToken) {
    if (!sessionToken || typeof sessionToken !== 'string') return false;
    return database.revokeSession(hashToken(sessionToken), Date.now());
  }

  async function listLoginEvents(userId, limit = 20) {
    return database.listLoginEvents(userId, limit);
  }

  return {
    ensureDemoUser,
    register,
    login,
    getSession,
    logout,
    listLoginEvents,
  };
}
