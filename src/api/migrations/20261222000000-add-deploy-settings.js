'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('applications', 'deploymentBranch', {
      type: Sequelize.STRING(255), allowNull: false, defaultValue: 'main',
    });
    await queryInterface.addColumn('applications', 'deploymentPort', {
      type: Sequelize.INTEGER, allowNull: false, defaultValue: 3000,
    });
  },
  async down(queryInterface) {
    await queryInterface.removeColumn('applications', 'deploymentPort');
    await queryInterface.removeColumn('applications', 'deploymentBranch');
  },
};
