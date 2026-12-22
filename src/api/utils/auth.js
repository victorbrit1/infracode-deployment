'use strict';

const {
  createHash,
  randomBytes,
  scrypt: scryptCallback,
  timingSafeEqual,
} = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(scryptCallback);

const SESSION_COOKIE_NAME = 'infracode_session';
const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const REMEMBER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const DEMO_USER = Object.freeze({
  name: 'Conta demo',
  email: 'demo@infracode.dev',
  password: 'infracode-demo',
});

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const DUMMY_SALT = '00000000000000000000000000000000';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derivedKey = await scrypt(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS);
  return `scrypt$${salt}$${Buffer.from(derivedKey).toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;

  const [, salt, expectedHex] = parts;
  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length !== SCRYPT_KEY_LENGTH) return false;

  const derived = Buffer.from(await scrypt(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS));
  return timingSafeEqual(derived, expected);
}

async function verifyDummyPassword(password) {
  await scrypt(String(password || ''), DUMMY_SALT, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS);
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function generateSessionToken() {
  return randomBytes(32).toString('base64url');
}

function parseCookies(cookieHeader) {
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

function serializeSessionCookie(token, maxAgeSeconds, { secure = false, persistent = true } = {}) {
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

function serializeClearSessionCookie({ secure = false } = {}) {
  return serializeSessionCookie('', 0, { secure, persistent: true });
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeName(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function validateRegister(body) {
  const errors = {};
  const input = body && typeof body === 'object' ? body : {};

  const name = normalizeName(input.name);
  const email = normalizeEmail(input.email);
  const password = typeof input.password === 'string' ? input.password : '';
  const remember = input.remember !== false;

  if (name.length < 2 || name.length > 80) {
    errors.name = 'Informe um nome com entre 2 e 80 caracteres.';
  }
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    errors.email = 'Informe um endereço de e-mail válido.';
  }
  if (password.length < 6 || password.length > 128) {
    errors.password = 'A senha deve ter entre 6 e 128 caracteres.';
  }

  return {
    errors,
    data: { name, email, password, remember },
  };
}

function validateLogin(body) {
  const errors = {};
  const input = body && typeof body === 'object' ? body : {};

  const email = normalizeEmail(input.email);
  const password = typeof input.password === 'string' ? input.password : '';
  const remember = input.remember !== false;

  if (!email || !EMAIL_PATTERN.test(email)) {
    errors.email = 'Informe um endereço de e-mail válido.';
  }
  if (!password) {
    errors.password = 'Informe sua senha.';
  }

  return {
    errors,
    data: { email, password, remember },
  };
}

function isUniqueConstraintError(error) {
  return (
    error?.name === 'SequelizeUniqueConstraintError' ||
    error?.original?.code === 'ER_DUP_ENTRY' ||
    error?.original?.errno === 1062 ||
    error?.code === 'ER_DUP_ENTRY'
  );
}

module.exports = {
  SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_MS,
  REMEMBER_SESSION_TTL_MS,
  DEMO_USER,
  hashPassword,
  verifyPassword,
  verifyDummyPassword,
  hashToken,
  generateSessionToken,
  parseCookies,
  serializeSessionCookie,
  serializeClearSessionCookie,
  validateRegister,
  validateLogin,
  isUniqueConstraintError,
};
