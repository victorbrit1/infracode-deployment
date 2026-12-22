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
  };

  return Application;
};
