'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('deployment_configs', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        allowNull: false,
      },
      application_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: {
          model: 'applications',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      encrypted_payload: {
        type: Sequelize.TEXT,
        allowNull: false,
      },
      key_version: {
        type: Sequelize.STRING(32),
        allowNull: false,
        defaultValue: 'v1',
      },
      env_keys: {
        type: Sequelize.TEXT,
        allowNull: false,
      },
      checksum: {
        type: Sequelize.CHAR(64),
        allowNull: false,
      },
      created_at: {
        type: Sequelize.DATE(3),
        allowNull: false,
      },
      updated_at: {
        type: Sequelize.DATE(3),
        allowNull: false,
      },
    });

    await queryInterface.addIndex('deployment_configs', ['application_id'], {
      name: 'idx_deployment_configs_application_id',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('deployment_configs');
  },
};
