'use strict';
module.exports = (sequelize, DataTypes) => {
  const model = sequelize.define('ManagedDatabase', {
    applicationId: { type: DataTypes.UUID, primaryKey: true },
    databaseName: { type: DataTypes.STRING(40), allowNull: false },
    encryptedPayload: { type: DataTypes.TEXT, allowNull: false },
    checksum: { type: DataTypes.CHAR(64), allowNull: false },
  }, { tableName: 'managed_databases' });
  model.associate = (models) => model.belongsTo(models.Application, { foreignKey: 'applicationId', onDelete: 'RESTRICT' });
  return model;
};
