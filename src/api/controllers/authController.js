'use strict';

const { Op } = require('sequelize');
const defaultModels = require('../models');
const {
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
} = require('../utils/auth');

function toTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function serializeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: toTimestamp(user.createdAt ?? user.created_at),
    lastLoginAt: toTimestamp(user.lastLoginAt ?? user.last_login_at),
  };
}

function serializeLoginEvent(event) {
  return {
    id: event.id,
    email: event.email,
    success: Boolean(event.success),
    reason: event.reason,
    ipAddress: event.ipAddress ?? event.ip_address ?? null,
    userAgent: event.userAgent ?? event.user_agent ?? null,
    createdAt: toTimestamp(event.createdAt ?? event.created_at),
  };
}

function isSecureRequest(req) {
  return Boolean(req.secure || req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https');
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 100);
  }
  const address = req.socket?.remoteAddress || req.ip || null;
  return address ? String(address).slice(0, 100) : null;
}

function getUserAgent(req) {
  const ua = req.headers['user-agent'];
  return ua ? String(ua).slice(0, 300) : null;
}

function getSessionTokenFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  return cookies.get(SESSION_COOKIE_NAME) || '';
}

function createAuthController(
  models = defaultModels,
  { sessionTtlMs = DEFAULT_SESSION_TTL_MS, rememberSessionTtlMs = REMEMBER_SESSION_TTL_MS } = {},
) {
  const { User, Session, LoginEvent } = models;

  async function recordLoginEvent({ userId = null, email, success, reason, req }) {
    await LoginEvent.create({
      userId,
      email,
      success: Boolean(success),
      reason,
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
  }

  async function createSessionForUser(userId, { remember = true, req, now = new Date() }) {
    const ttlMs = remember ? rememberSessionTtlMs : sessionTtlMs;
    const token = generateSessionToken();
    const tokenHash = hashToken(token);
    const expiresAt = new Date(now.getTime() + ttlMs);

    await Session.create({
      userId,
      tokenHash,
      userAgent: getUserAgent(req),
      ipAddress: getClientIp(req),
      lastSeenAt: now,
      expiresAt,
      revokedAt: null,
    });

    await Session.destroy({
      where: {
        expiresAt: { [Op.lte]: now },
      },
    });

    return {
      sessionToken: token,
      expiresAt: expiresAt.getTime(),
      maxAgeSeconds: Math.floor(ttlMs / 1000),
      persistent: Boolean(remember),
    };
  }

  async function findActiveSession(sessionToken) {
    if (!sessionToken || typeof sessionToken !== 'string') return null;

    const now = new Date();
    const session = await Session.findOne({
      where: {
        tokenHash: hashToken(sessionToken),
        revokedAt: null,
        expiresAt: { [Op.gt]: now },
      },
      include: [
        {
          model: User,
          as: 'user',
          required: true,
        },
      ],
    });

    if (!session || !session.user) return null;

    await session.update({ lastSeenAt: now });
    return {
      sessionId: session.id,
      expiresAt: toTimestamp(session.expiresAt),
      user: serializeUser(session.user),
    };
  }

  async function ensureDemoUser() {
    const existing = await User.findOne({ where: { email: DEMO_USER.email } });
    if (existing) return serializeUser(existing);

    const passwordHash = await hashPassword(DEMO_USER.password);
    try {
      const created = await User.create({
        name: DEMO_USER.name,
        email: DEMO_USER.email,
        passwordHash,
        lastLoginAt: null,
      });
      return serializeUser(created);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const concurrent = await User.findOne({ where: { email: DEMO_USER.email } });
        if (concurrent) return serializeUser(concurrent);
      }
      throw error;
    }
  }

  return {
    ensureDemoUser,

    async register(req, res) {
      const { errors, data } = validateRegister(req.body);
      if (Object.keys(errors).length) {
        return res.status(400).json({ error: Object.values(errors)[0], errors });
      }

      const existing = await User.findOne({ where: { email: data.email } });
      if (existing) {
        return res.status(409).json({ error: 'Já existe uma conta cadastrada com este e-mail.' });
      }

      const now = new Date();
      const passwordHash = await hashPassword(data.password);

      let user;
      try {
        user = await User.create({
          name: data.name,
          email: data.email,
          passwordHash,
          lastLoginAt: now,
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          return res.status(409).json({ error: 'Já existe uma conta cadastrada com este e-mail.' });
        }
        throw error;
      }

      const session = await createSessionForUser(user.id, { remember: data.remember, req, now });
      await recordLoginEvent({
        userId: user.id,
        email: data.email,
        success: true,
        reason: 'register',
        req,
      });

      res.setHeader(
        'Set-Cookie',
        serializeSessionCookie(session.sessionToken, session.maxAgeSeconds, {
          secure: isSecureRequest(req),
          persistent: session.persistent,
        }),
      );
      return res.status(201).json({
        authenticated: true,
        user: serializeUser(user),
      });
    },

    async login(req, res) {
      const { errors, data } = validateLogin(req.body);
      if (Object.keys(errors).length) {
        return res.status(400).json({ error: 'Informe e-mail e senha para entrar.', errors });
      }

      const user = await User.findOne({ where: { email: data.email } });
      if (!user) {
        await verifyDummyPassword(data.password);
        await recordLoginEvent({
          userId: null,
          email: data.email,
          success: false,
          reason: 'user_not_found',
          req,
        });
        return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
      }

      const validPassword = await verifyPassword(data.password, user.passwordHash);
      if (!validPassword) {
        await recordLoginEvent({
          userId: user.id,
          email: data.email,
          success: false,
          reason: 'invalid_password',
          req,
        });
        return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
      }

      const now = new Date();
      await user.update({ lastLoginAt: now });
      const session = await createSessionForUser(user.id, { remember: data.remember, req, now });
      await recordLoginEvent({
        userId: user.id,
        email: data.email,
        success: true,
        reason: 'login',
        req,
      });

      res.setHeader(
        'Set-Cookie',
        serializeSessionCookie(session.sessionToken, session.maxAgeSeconds, {
          secure: isSecureRequest(req),
          persistent: session.persistent,
        }),
      );
      return res.status(200).json({
        authenticated: true,
        user: serializeUser(user),
      });
    },

    async me(req, res) {
      const sessionToken = getSessionTokenFromRequest(req);
      const session = await findActiveSession(sessionToken);

      if (!session) {
        if (sessionToken) {
          res.setHeader('Set-Cookie', serializeClearSessionCookie({ secure: isSecureRequest(req) }));
        }
        return res.status(401).json({
          authenticated: false,
          error: 'Sessão inválida ou expirada.',
        });
      }

      return res.status(200).json({
        authenticated: true,
        user: session.user,
        expiresAt: session.expiresAt,
      });
    },

    async logout(req, res) {
      const sessionToken = getSessionTokenFromRequest(req);
      if (sessionToken) {
        await Session.update(
          { revokedAt: new Date() },
          {
            where: {
              tokenHash: hashToken(sessionToken),
              revokedAt: null,
            },
          },
        );
      }

      res.setHeader('Set-Cookie', serializeClearSessionCookie({ secure: isSecureRequest(req) }));
      return res.status(200).json({ ok: true });
    },

    async history(req, res) {
      const sessionToken = getSessionTokenFromRequest(req);
      const session = await findActiveSession(sessionToken);
      if (!session) {
        return res.status(401).json({
          authenticated: false,
          error: 'Autenticação necessária.',
        });
      }

      const safeLimit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));
      const events = await LoginEvent.findAll({
        where: { userId: session.user.id },
        order: [['createdAt', 'DESC']],
        limit: safeLimit,
      });

      return res.status(200).json({
        events: events.map(serializeLoginEvent),
      });
    },
  };
}

const defaultController = createAuthController();

module.exports = Object.assign(defaultController, { createAuthController });
