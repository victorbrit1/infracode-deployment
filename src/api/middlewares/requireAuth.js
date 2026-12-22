'use strict';

const { Op } = require('sequelize');
const { Session, User } = require('../models');
const { SESSION_COOKIE_NAME, parseCookies, hashToken } = require('../utils/auth');

async function requireAuth(req, res, next) {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const sessionToken = cookies.get(SESSION_COOKIE_NAME) || '';

    if (!sessionToken) {
      return res.status(401).json({
        authenticated: false,
        error: 'Autenticação necessária.',
      });
    }

    const session = await Session.findOne({
      where: {
        tokenHash: hashToken(sessionToken),
        revokedAt: null,
        expiresAt: { [Op.gt]: new Date() },
      },
      include: [
        {
          model: User,
          as: 'user',
          required: true,
        },
      ],
    });

    if (!session || !session.user) {
      return res.status(401).json({
        authenticated: false,
        error: 'Sessão inválida ou expirada.',
      });
    }

    req.user = session.user;
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = requireAuth;