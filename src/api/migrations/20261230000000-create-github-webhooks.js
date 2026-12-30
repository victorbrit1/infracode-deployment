'use strict';

module.exports = {
  async up(q, S) {
    const applicationId = { type: S.UUID, allowNull: false,
      references: { model: 'applications', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' };
    const timestamps = { createdAt: { type: S.DATE, allowNull: false }, updatedAt: { type: S.DATE, allowNull: false } };
    await q.createTable('application_webhooks', {
      applicationId: { ...applicationId, primaryKey: true },
      enabled: { type: S.BOOLEAN, allowNull: false, defaultValue: false },
      repositoryUrl: { type: S.STRING(255), allowNull: false },
      branch: { type: S.STRING(255), allowNull: false },
      encryptedPayload: { type: S.TEXT, allowNull: false },
      checksum: { type: S.CHAR(64), allowNull: false }, ...timestamps,
    });
    await q.createTable('webhook_deliveries', {
      id: { type: S.UUID, primaryKey: true, allowNull: false }, applicationId,
      sequence: { type: S.BIGINT, autoIncrement: true, unique: true, allowNull: false },
      externalId: { type: S.UUID, allowNull: false },
      commitSha: { type: S.CHAR(40), allowNull: false },
      branch: { type: S.STRING(255), allowNull: false },
      repositoryUrl: { type: S.STRING(255), allowNull: false },
      status: { type: S.ENUM('pending', 'queued', 'ignored'), allowNull: false, defaultValue: 'pending' },
      reason: { type: S.STRING(255), allowNull: true },
      deploymentId: { type: S.UUID, allowNull: true,
        references: { model: 'deployments', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, ...timestamps,
    });
    await q.addIndex('webhook_deliveries', ['applicationId', 'externalId'], { unique: true, name: 'webhook_delivery_unique' });
    await q.addIndex('webhook_deliveries', ['status', 'sequence'], { name: 'webhook_delivery_pending' });
  },
  async down(q) {
    await q.dropTable('webhook_deliveries');
    await q.dropTable('application_webhooks');
  },
};
