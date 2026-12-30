'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('login_events', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        allowNull: false,
      },
      user_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: {
          model: 'users',
          key: 'id',
        },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      },
      email: {
        type: Sequelize.STRING(254),
        allowNull: false,
      },
      success: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
      },
      reason: {
        type: Sequelize.STRING(50),
        allowNull: true,
      },
      ip_address: {
        type: Sequelize.STRING(100),
        allowNull: true,
      },
      user_agent: {
        type: Sequelize.STRING(300),
        allowNull: true,
      },
      created_at: {
        type: Sequelize.DATE(3),
        allowNull: false,
      },
    });

    await queryInterface.addIndex('login_events', ['email'], { name: 'idx_login_events_email' });
    await queryInterface.addIndex('login_events', ['user_id'], { name: 'idx_login_events_user_id' });
    await queryInterface.addIndex('login_events', ['created_at'], { name: 'idx_login_events_created_at' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('login_events');
  },
};
