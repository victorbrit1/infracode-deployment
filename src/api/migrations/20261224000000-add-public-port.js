'use strict';
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('applications', 'publicPort', { type: Sequelize.INTEGER, allowNull: true, unique: true });
  },
  async down(queryInterface) { await queryInterface.removeColumn('applications', 'publicPort'); },
};
