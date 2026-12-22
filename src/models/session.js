'use strict';

module.exports = (sequelize, DataTypes) => {
  const Session = sequelize.define(
    'Session',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      userId: {
        type: DataTypes.UUID,
        allowNull: false,
        field: 'user_id',
      },
      tokenHash: {
        type: DataTypes.CHAR(64),
        allowNull: false,
        unique: true,
        field: 'token_hash',
      },
      userAgent: {
        type: DataTypes.STRING(300),
        allowNull: true,
        field: 'user_agent',
      },
      ipAddress: {
        type: DataTypes.STRING(100),
        allowNull: true,
        field: 'ip_address',
      },
      lastSeenAt: {
        type: DataTypes.DATE(3),
        allowNull: false,
        field: 'last_seen_at',
      },
      expiresAt: {
        type: DataTypes.DATE(3),
        allowNull: false,
        field: 'expires_at',
      },
      revokedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        field: 'revoked_at',
      },
    },
    {
      tableName: 'sessions',
      underscored: true,
      timestamps: true,
      createdAt: 'created_at',
      updatedAt: false,
    },
  );

  Session.associate = (models) => {
    Session.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user',
    });
  };

  return Session;
};
