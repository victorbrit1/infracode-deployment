'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { describe, it } = require('node:test');
const { Op } = require('sequelize');
const realModels = require('../models');
const { createApp } = require('../server');
const {
  DEMO_USER,
  SESSION_COOKIE_NAME,
  hashPassword,
  verifyPassword,
  validateRegister,
  validateLogin,
} = require('../utils/auth');

function extractCookiePair(setCookieHeader) {
  assert.ok(setCookieHeader, 'expected Set-Cookie header');
  const firstSegment = setCookieHeader.split(';')[0];
  assert.ok(firstSegment.startsWith(`${SESSION_COOKIE_NAME}=`));
  return firstSegment;
}

function createFakeSequelizeModels() {
  const users = new Map();
  const sessions = new Map();
  const loginEvents = [];

  function wrapUser(record) {
    return {
      ...record,
      async update(fields) {
        Object.assign(record, fields, { updatedAt: new Date() });
        Object.assign(this, record);
        return this;
      },
    };
  }

  function wrapSession(record, userRecord) {
    return {
      ...record,
      user: userRecord ? wrapUser(userRecord) : undefined,
      async update(fields) {
        Object.assign(record, fields);
        Object.assign(this, record);
        return this;
      },
    };
  }

  const User = {
    async findOne({ where }) {
      const email = String(where.email || '').toLowerCase();
      const found = [...users.values()].find((item) => item.email.toLowerCase() === email);
      return found ? wrapUser(found) : null;
    },
    async create(data) {
      const email = String(data.email || '').toLowerCase();
      const duplicate = [...users.values()].find((item) => item.email.toLowerCase() === email);
      if (duplicate) {
        const error = new Error('Validation error');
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
      return wrapUser(record);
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
      return wrapSession(record);
    },
    async findOne({ where }) {
      const gtDate = where.expiresAt?.[Op.gt];
      const match = [...sessions.values()].find((item) => {
        if (where.tokenHash && item.tokenHash !== where.tokenHash) return false;
        if (where.revokedAt === null && item.revokedAt !== null) return false;
        if (gtDate && !(item.expiresAt.getTime() > gtDate.getTime())) return false;
        return true;
      });
      if (!match) return null;
      const userRecord = users.get(match.userId);
      if (!userRecord) return null;
      return wrapSession(match, userRecord);
    },
    async update(fields, { where }) {
      let count = 0;
      for (const item of sessions.values()) {
        if (where.tokenHash && item.tokenHash !== where.tokenHash) continue;
        if (where.revokedAt === null && item.revokedAt !== null) continue;
        Object.assign(item, fields);
        count += 1;
      }
      return [count];
    },
    async destroy({ where }) {
      const lteDate = where.expiresAt?.[Op.lte];
      let removed = 0;
      for (const [id, item] of sessions.entries()) {
        if (lteDate && item.expiresAt.getTime() <= lteDate.getTime()) {
          sessions.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
  };

  const LoginEvent = {
    async create(data) {
      const record = {
        id: data.id || randomUUID(),
        userId: data.userId ?? null,
        email: data.email,
        success: Boolean(data.success),
        reason: data.reason ?? null,
        ipAddress: data.ipAddress ?? null,
        userAgent: data.userAgent ?? null,
        createdAt: new Date(),
      };
      loginEvents.push(record);
      return record;
    },
    async findAll({ where, limit = 20 }) {
      return loginEvents
        .filter((item) => item.userId === where.userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit);
    },
  };

  return {
    User,
    Session,
    LoginEvent,
    sequelize: {
      async authenticate() {},
    },
  };
}

async function startTestApp({ models = createFakeSequelizeModels(), seedDemo = true, sessionTtlMs, rememberSessionTtlMs } = {}) {
  const { app, authController } = createApp({ models, sessionTtlMs, rememberSessionTtlMs });
  if (seedDemo) {
    await authController.ensureDemoUser();
  }
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    models,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe('Express + Sequelize auth backend', () => {
  it('registers User, Session, and LoginEvent Sequelize models with expected table mappings and associations', () => {
    assert.ok(realModels.User);
    assert.ok(realModels.Session);
    assert.ok(realModels.LoginEvent);
    assert.equal(realModels.User.getTableName(), 'users');
    assert.equal(realModels.Session.getTableName(), 'sessions');
    assert.equal(realModels.LoginEvent.getTableName(), 'login_events');
    assert.ok(realModels.User.associations.sessions);
    assert.ok(realModels.User.associations.loginEvents);
    assert.ok(realModels.Session.associations.user);
    assert.ok(realModels.LoginEvent.associations.user);
  });

  it('hashes and verifies passwords and validates auth payloads', async () => {
    const hash1 = await hashPassword('segredo-123');
    const hash2 = await hashPassword('segredo-123');

    assert.notEqual(hash1, hash2);
    assert.ok(hash1.startsWith('scrypt$'));
    assert.equal(await verifyPassword('segredo-123', hash1), true);
    assert.equal(await verifyPassword('errada', hash1), false);

    const badReg = validateRegister({ name: 'A', email: 'invalido', password: '123' });
    assert.ok(badReg.errors.name);
    assert.ok(badReg.errors.email);
    assert.ok(badReg.errors.password);

    const badLogin = validateLogin({ email: '', password: '' });
    assert.ok(badLogin.errors.email);
    assert.ok(badLogin.errors.password);
  });

  it('authenticates demo user, persists session across server restarts, and records login history', async () => {
    const sharedModels = createFakeSequelizeModels();
    const instance1 = await startTestApp({ models: sharedModels });
    let sessionCookie = '';

    try {
      const health = await fetch(`${instance1.baseUrl}/health`);
      assert.equal(health.status, 200);
      assert.equal((await health.json()).status, 'ok');

      const apiHealth = await fetch(`${instance1.baseUrl}/api/health`);
      assert.equal(apiHealth.status, 200);

      const unauth = await fetch(`${instance1.baseUrl}/api/auth/me`);
      assert.equal(unauth.status, 401);

      const badJson = await fetch(`${instance1.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      assert.equal(badJson.status, 400);

      const badLogin = await fetch(`${instance1.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: DEMO_USER.email, password: 'wrong-password' }),
      });
      assert.equal(badLogin.status, 401);

      const goodLogin = await fetch(`${instance1.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: DEMO_USER.email, password: DEMO_USER.password, remember: true }),
      });
      assert.equal(goodLogin.status, 200);
      const setCookie = goodLogin.headers.get('set-cookie');
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Lax/i);
      assert.match(setCookie, /Max-Age=\d+/i);
      sessionCookie = extractCookiePair(setCookie);

      const body = await goodLogin.json();
      assert.equal(body.authenticated, true);
      assert.equal(body.user.email, DEMO_USER.email);
      assert.ok(typeof body.user.lastLoginAt === 'number');
    } finally {
      await instance1.close();
    }

    const instance2 = await startTestApp({ models: sharedModels });
    try {
      const me = await fetch(`${instance2.baseUrl}/api/auth/me`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(me.status, 200);
      const meBody = await me.json();
      assert.equal(meBody.authenticated, true);
      assert.equal(meBody.user.email, DEMO_USER.email);

      const history = await fetch(`${instance2.baseUrl}/api/auth/history`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(history.status, 200);
      const historyBody = await history.json();
      assert.equal(historyBody.events.length, 2);
      assert.equal(historyBody.events[0].success, true);
      assert.equal(historyBody.events[1].success, false);

      const logout = await fetch(`${instance2.baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: sessionCookie },
      });
      assert.equal(logout.status, 200);
      assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/i);

      const afterLogout = await fetch(`${instance2.baseUrl}/api/auth/me`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(afterLogout.status, 401);
    } finally {
      await instance2.close();
    }
  });

  it('registers a new user, rejects duplicates with 409, and authenticates after restart', async () => {
    const sharedModels = createFakeSequelizeModels();
    const instance1 = await startTestApp({ models: sharedModels, seedDemo: false });

    try {
      const invalid = await fetch(`${instance1.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ana', email: 'ana@empresa.com', password: '123' }),
      });
      assert.equal(invalid.status, 400);
      const invalidBody = await invalid.json();
      assert.ok(invalidBody.error);
      assert.ok(invalidBody.errors.password);

      const created = await fetch(`${instance1.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ana Silva', email: 'ANA@Empresa.com', password: 'senha-segura' }),
      });
      assert.equal(created.status, 201);
      const createdBody = await created.json();
      assert.equal(createdBody.user.name, 'Ana Silva');
      assert.equal(createdBody.user.email, 'ana@empresa.com');

      const duplicate = await fetch(`${instance1.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Outra Ana', email: 'ana@empresa.com', password: 'outra-senha' }),
      });
      assert.equal(duplicate.status, 409);
    } finally {
      await instance1.close();
    }

    const instance2 = await startTestApp({ models: sharedModels, seedDemo: false });
    try {
      const login = await fetch(`${instance2.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'ana@empresa.com', password: 'senha-segura', remember: false }),
      });
      assert.equal(login.status, 200);
      assert.doesNotMatch(login.headers.get('set-cookie') || '', /Max-Age=/i);
      const loginBody = await login.json();
      assert.equal(loginBody.user.name, 'Ana Silva');
    } finally {
      await instance2.close();
    }
  });

  it('rejects expired sessions and serves static frontend files', async () => {
    const instance = await startTestApp({
      sessionTtlMs: 25,
      rememberSessionTtlMs: 25,
    });

    try {
      const home = await fetch(`${instance.baseUrl}/`);
      assert.equal(home.status, 200);
      assert.match(home.headers.get('content-type') || '', /text\/html/i);

      const login = await fetch(`${instance.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: DEMO_USER.email, password: DEMO_USER.password }),
      });
      assert.equal(login.status, 200);
      const cookie = extractCookiePair(login.headers.get('set-cookie'));

      await new Promise((resolve) => setTimeout(resolve, 60));

      const expired = await fetch(`${instance.baseUrl}/api/auth/me`, {
        headers: { Cookie: cookie },
      });
      assert.equal(expired.status, 401);
    } finally {
      await instance.close();
    }
  });
});
