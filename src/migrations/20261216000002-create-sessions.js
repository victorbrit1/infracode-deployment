'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('sessions', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        allowNull: false,
      },
      user_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'users',
          key: 'id',
        },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      token_hash: {
        type: Sequelize.CHAR(64),
        allowNull: false,
        unique: true,
      },
      user_agent: {
        type: Sequelize.STRING(300),
        allowNull: true,
      },
      ip_address: {
        type: Sequelize.STRING(100),
        allowNull: true,
      },
      created_at: {
        type: Sequelize.DATE(3),
        allowNull: false,
      },
      last_seen_at: {
        type: Sequelize.DATE(3),
        allowNull: false,
      },
      expires_at: {
        type: Sequelize.DATE(3),
        allowNull: false,
      },
      revoked_at: {
        type: Sequelize.DATE(3),
        allowNull: true,
      },
    });

    await queryInterface.addIndex('sessions', ['user_id'], { name: 'idx_sessions_user_id' });
    await queryInterface.addIndex('sessions', ['expires_at'], { name: 'idx_sessions_expires_at' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('sessions');
  },
};
