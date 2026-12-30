'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('deployments', {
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
      operation_type: {
        type: Sequelize.ENUM('deploy', 'rollback'),
        allowNull: false,
        defaultValue: 'deploy',
      },
      source_deployment_id: {
        type: Sequelize.UUID,
        allowNull: true,
      },
      previous_active_deployment_id: {
        type: Sequelize.UUID,
        allowNull: true,
      },
      requested_by_user_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: {
          model: 'users',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      branch: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      commit_sha: {
        type: Sequelize.CHAR(40),
        allowNull: false,
      },
      image_tag: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      image_ref: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      image_digest: {
        type: Sequelize.STRING(128),
        allowNull: true,
      },
      container_name: {
        type: Sequelize.STRING(128),
        allowNull: true,
      },
      container_id: {
        type: Sequelize.STRING(128),
        allowNull: true,
      },
      status: {
        type: Sequelize.ENUM('queued', 'running', 'verifying', 'switching', 'succeeded', 'failed', 'canceled'),
        allowNull: false,
        defaultValue: 'queued',
      },
      runtime_config: {
        type: Sequelize.TEXT,
        allowNull: false,
      },
      config_secret_ref: {
        type: Sequelize.UUID,
        allowNull: true,
        references: {
          model: 'deployment_configs',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      schema_version: {
        type: Sequelize.STRING(128),
        allowNull: true,
      },
      schema_compatibility: {
        type: Sequelize.ENUM('compatible', 'breaking', 'unknown'),
        allowNull: false,
        defaultValue: 'unknown',
      },
      schema_notes: {
        type: Sequelize.STRING(500),
        allowNull: true,
      },
      recovery_procedure: {
        type: Sequelize.STRING(500),
        allowNull: true,
      },
      idempotency_key: {
        type: Sequelize.STRING(128),
        allowNull: true,
      },
      error_code: {
        type: Sequelize.STRING(64),
        allowNull: true,
      },
      error_message: {
        type: Sequelize.STRING(500),
        allowNull: true,
      },
      logs: {
        type: Sequelize.TEXT,
        allowNull: false,
      },
      worker_id: {
        type: Sequelize.STRING(128),
        allowNull: true,
      },
      lease_expires_at: {
        type: Sequelize.DATE(3),
        allowNull: true,
      },
      started_at: {
        type: Sequelize.DATE(3),
        allowNull: true,
      },
      finished_at: {
        type: Sequelize.DATE(3),
        allowNull: true,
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

    await queryInterface.addConstraint('deployments', {
      fields: ['source_deployment_id'],
      type: 'foreign key',
      name: 'fk_deployments_source_deployment',
      references: {
        table: 'deployments',
        field: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });

    await queryInterface.addConstraint('deployments', {
      fields: ['previous_active_deployment_id'],
      type: 'foreign key',
      name: 'fk_deployments_previous_active_deployment',
      references: {
        table: 'deployments',
        field: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });

    await queryInterface.addIndex('deployments', ['application_id', 'created_at'], {
      name: 'idx_deployments_app_created',
    });
    await queryInterface.addIndex('deployments', ['status', 'created_at'], {
      name: 'idx_deployments_status_created',
    });
    await queryInterface.addIndex('deployments', ['application_id', 'idempotency_key'], {
      unique: true,
      name: 'uq_deployments_app_idempotency',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeConstraint('deployments', 'fk_deployments_previous_active_deployment');
    await queryInterface.removeConstraint('deployments', 'fk_deployments_source_deployment');
    await queryInterface.dropTable('deployments');
  },
};
