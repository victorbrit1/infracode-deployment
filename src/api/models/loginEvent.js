'use strict';

module.exports = (sequelize, DataTypes) => {
  const LoginEvent = sequelize.define(
    'LoginEvent',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      userId: {
        type: DataTypes.UUID,
        allowNull: true,
        field: 'user_id',
      },
      email: {
        type: DataTypes.STRING(254),
        allowNull: false,
      },
      success: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
      },
      reason: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      ipAddress: {
        type: DataTypes.STRING(100),
        allowNull: true,
        field: 'ip_address',
      },
      userAgent: {
        type: DataTypes.STRING(300),
        allowNull: true,
        field: 'user_agent',
      },
    },
    {
      tableName: 'login_events',
      underscored: true,
      timestamps: true,
      createdAt: 'created_at',
      updatedAt: false,
    },
  );

  LoginEvent.associate = (models) => {
    LoginEvent.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user',
    });
  };

  return LoginEvent;
};
