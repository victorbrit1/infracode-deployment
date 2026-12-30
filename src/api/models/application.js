'use strict';

module.exports = (sequelize, DataTypes) => {
  const Application = sequelize.define(
    'Application',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      userId: {
        type: DataTypes.UUID,
        allowNull: true,
      },
      name: {
        type: DataTypes.STRING(80),
        allowNull: false,
      },
      description: {
        type: DataTypes.STRING(300),
        allowNull: false,
        defaultValue: '',
      },
      repositoryUrl: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      deploymentBranch: {
        type: DataTypes.STRING(255),
        allowNull: false,
        defaultValue: 'main',
      },
      deploymentPort: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 3000,
      },
      publicPort: { type: DataTypes.INTEGER, allowNull: true, unique: true },
      mysqlSettings: { type: DataTypes.TEXT, allowNull: true },
      activeDeploymentId: {
        type: DataTypes.UUID,
        allowNull: true,
      },
      activeOperationId: {
        type: DataTypes.UUID,
        allowNull: true,
      },
    },
    {
      tableName: 'applications',
    },
  );

  Application.associate = (models) => {
    Application.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user',
      onDelete: 'CASCADE',
    });
    if (models.Deployment) {
      Application.hasMany(models.Deployment, {
        foreignKey: 'applicationId',
        as: 'deployments',
        onDelete: 'CASCADE',
      });
      Application.belongsTo(models.Deployment, {
        foreignKey: 'activeDeploymentId',
        as: 'activeDeployment',
        onDelete: 'SET NULL',
      });
      Application.belongsTo(models.Deployment, {
        foreignKey: 'activeOperationId',
        as: 'activeOperation',
        onDelete: 'SET NULL',
      });
    }
    if (models.DeploymentConfig) {
      Application.hasMany(models.DeploymentConfig, {
        foreignKey: 'applicationId',
        as: 'deploymentConfigs',
        onDelete: 'CASCADE',
      });
    }
  };

  return Application;
};
