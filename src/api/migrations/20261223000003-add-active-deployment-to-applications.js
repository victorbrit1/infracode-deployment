'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('applications', 'activeDeploymentId', {
      type: Sequelize.UUID,
      allowNull: true,
      references: {
        model: 'deployments',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });

    await queryInterface.addColumn('applications', 'activeOperationId', {
      type: Sequelize.UUID,
      allowNull: true,
      references: {
        model: 'deployments',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('applications', 'activeOperationId');
    await queryInterface.removeColumn('applications', 'activeDeploymentId');
  },
};
