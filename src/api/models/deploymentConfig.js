'use strict';

module.exports = (sequelize, DataTypes) => {
  const DeploymentConfig = sequelize.define(
    'DeploymentConfig',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      applicationId: {
        type: DataTypes.UUID,
        allowNull: false,
        field: 'application_id',
      },
      encryptedPayload: {
        type: DataTypes.TEXT,
        allowNull: false,
        field: 'encrypted_payload',
      },
      keyVersion: {
        type: DataTypes.STRING(32),
        allowNull: false,
        defaultValue: 'v1',
        field: 'key_version',
      },
      envKeys: {
        type: DataTypes.TEXT,
        allowNull: false,
        defaultValue: '[]',
        field: 'env_keys',
      },
      checksum: {
        type: DataTypes.CHAR(64),
        allowNull: false,
      },
    },
    {
      tableName: 'deployment_configs',
      underscored: true,
      timestamps: true,
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  );

  DeploymentConfig.associate = (models) => {
    DeploymentConfig.belongsTo(models.Application, {
      foreignKey: 'applicationId',
      as: 'application',
      onDelete: 'CASCADE',
    });
    if (models.Deployment) {
      DeploymentConfig.hasMany(models.Deployment, {
        foreignKey: 'configSecretRef',
        as: 'deployments',
        onDelete: 'SET NULL',
      });
    }
  };

  return DeploymentConfig;
};
