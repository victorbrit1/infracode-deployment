'use strict';

module.exports = (sequelize, S) => {
  const WebhookDelivery = sequelize.define('WebhookDelivery', {
    id: { type: S.UUID, defaultValue: S.UUIDV4, primaryKey: true },
    sequence: { type: S.BIGINT, autoIncrement: true, unique: true, allowNull: false },
    applicationId: { type: S.UUID, allowNull: false },
    externalId: { type: S.UUID, allowNull: false },
    commitSha: { type: S.CHAR(40), allowNull: false },
    branch: { type: S.STRING(255), allowNull: false },
    repositoryUrl: { type: S.STRING(255), allowNull: false },
    status: { type: S.ENUM('pending', 'queued', 'ignored'), allowNull: false, defaultValue: 'pending' },
    reason: { type: S.STRING(255), allowNull: true },
    deploymentId: { type: S.UUID, allowNull: true },
  }, { tableName: 'webhook_deliveries', indexes: [
    { unique: true, fields: ['applicationId', 'externalId'] },
    { fields: ['status', 'sequence'] },
  ] });
  WebhookDelivery.associate = models => {
    WebhookDelivery.belongsTo(models.Application, { foreignKey: 'applicationId', as: 'application', onDelete: 'CASCADE' });
  };
  return WebhookDelivery;
};
