'use strict';
module.exports = {
  async up(q, S) {
    await q.addColumn('applications', 'mysqlSettings', { type: S.TEXT, allowNull: true });
    await q.createTable('managed_databases', {
      applicationId: { type: S.UUID, primaryKey: true, references: { model: 'applications', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
      databaseName: { type: S.STRING(40), allowNull: false },
      encryptedPayload: { type: S.TEXT, allowNull: false }, checksum: { type: S.CHAR(64), allowNull: false },
      createdAt: { type: S.DATE, allowNull: false }, updatedAt: { type: S.DATE, allowNull: false },
    });
  },
  async down(q) { await q.dropTable('managed_databases'); await q.removeColumn('applications', 'mysqlSettings'); },
};
