'use strict';

module.exports = (sequelize, DataTypes) => {
  const Deployment = sequelize.define(
    'Deployment',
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
      operationType: {
        type: DataTypes.ENUM('deploy', 'rollback'),
        allowNull: false,
        defaultValue: 'deploy',
        field: 'operation_type',
      },
      sourceDeploymentId: {
        type: DataTypes.UUID,
        allowNull: true,
        field: 'source_deployment_id',
      },
      previousActiveDeploymentId: {
        type: DataTypes.UUID,
        allowNull: true,
        field: 'previous_active_deployment_id',
      },
      requestedByUserId: {
        type: DataTypes.UUID,
        allowNull: true,
        field: 'requested_by_user_id',
      },
      branch: {
        type: DataTypes.STRING(255),
        allowNull: false,
      },
      commitSha: {
        type: DataTypes.CHAR(40),
        allowNull: false,
        field: 'commit_sha',
      },
      imageTag: {
        type: DataTypes.STRING(255),
        allowNull: false,
        field: 'image_tag',
      },
      imageRef: {
        type: DataTypes.STRING(255),
        allowNull: false,
        field: 'image_ref',
      },
      imageDigest: {
        type: DataTypes.STRING(128),
        allowNull: true,
        field: 'image_digest',
      },
      containerName: {
        type: DataTypes.STRING(128),
        allowNull: true,
        field: 'container_name',
      },
      containerId: {
        type: DataTypes.STRING(128),
        allowNull: true,
        field: 'container_id',
      },
      status: {
        type: DataTypes.ENUM('queued', 'running', 'verifying', 'switching', 'succeeded', 'failed', 'canceled'),
        allowNull: false,
        defaultValue: 'queued',
      },
      runtimeConfig: {
        type: DataTypes.TEXT,
        allowNull: false,
        defaultValue: '{}',
        field: 'runtime_config',
      },
      configSecretRef: {
        type: DataTypes.UUID,
        allowNull: true,
        field: 'config_secret_ref',
      },
      schemaVersion: {
        type: DataTypes.STRING(128),
        allowNull: true,
        field: 'schema_version',
      },
      schemaCompatibility: {
        type: DataTypes.ENUM('compatible', 'breaking', 'unknown'),
        allowNull: false,
        defaultValue: 'unknown',
        field: 'schema_compatibility',
      },
      schemaNotes: {
        type: DataTypes.STRING(500),
        allowNull: true,
        field: 'schema_notes',
      },
      recoveryProcedure: {
        type: DataTypes.STRING(500),
        allowNull: true,
        field: 'recovery_procedure',
      },
      idempotencyKey: {
        type: DataTypes.STRING(128),
        allowNull: true,
        field: 'idempotency_key',
      },
      errorCode: {
        type: DataTypes.STRING(64),
        allowNull: true,
        field: 'error_code',
      },
      errorMessage: {
        type: DataTypes.STRING(500),
        allowNull: true,
        field: 'error_message',
      },
      logs: {
        type: DataTypes.TEXT,
        allowNull: false,
        defaultValue: '',
      },
      workerId: {
        type: DataTypes.STRING(128),
        allowNull: true,
        field: 'worker_id',
      },
      leaseExpiresAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        field: 'lease_expires_at',
      },
      startedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        field: 'started_at',
      },
      finishedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        field: 'finished_at',
      },
    },
    {
      tableName: 'deployments',
      underscored: true,
      timestamps: true,
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  );

  Deployment.associate = (models) => {
    Deployment.belongsTo(models.Application, {
      foreignKey: 'applicationId',
      as: 'application',
      onDelete: 'CASCADE',
    });
    Deployment.belongsTo(models.Deployment, {
      foreignKey: 'sourceDeploymentId',
      as: 'sourceDeployment',
      onDelete: 'SET NULL',
    });
    Deployment.belongsTo(models.Deployment, {
      foreignKey: 'previousActiveDeploymentId',
      as: 'previousActiveDeployment',
      onDelete: 'SET NULL',
    });
    if (models.User) {
      Deployment.belongsTo(models.User, {
        foreignKey: 'requestedByUserId',
        as: 'requestedBy',
        onDelete: 'SET NULL',
      });
    }
    if (models.DeploymentConfig) {
      Deployment.belongsTo(models.DeploymentConfig, {
        foreignKey: 'configSecretRef',
        as: 'configSnapshot',
        onDelete: 'SET NULL',
      });
    }
  };

  return Deployment;
};
