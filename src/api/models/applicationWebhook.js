'use strict';

module.exports = (sequelize, S) => sequelize.define('ApplicationWebhook', {
  applicationId: { type: S.UUID, primaryKey: true },
  enabled: { type: S.BOOLEAN, allowNull: false, defaultValue: false },
  repositoryUrl: { type: S.STRING(255), allowNull: false },
  branch: { type: S.STRING(255), allowNull: false },
  encryptedPayload: { type: S.TEXT, allowNull: false },
  checksum: { type: S.CHAR(64), allowNull: false },
}, { tableName: 'application_webhooks' });
