'use strict';

module.exports = {
    async up(queryInterface, Sequelize) {
        await queryInterface.createTable('applications', {
            id: {
                type: Sequelize.UUID,
                primaryKey: true,
                allowNull: false
            },
            name: {
                type: Sequelize.STRING(80),
                allowNull: false
            },
            description: {
                type: Sequelize.STRING(300),
                allowNull: false,
                defaultValue: ''
            },
            repositoryUrl: {
                type: Sequelize.STRING(255),
                allowNull: true
            },
            createdAt: {
                type: Sequelize.DATE,
                allowNull: false
            },
            updatedAt: {
                type: Sequelize.DATE,
                allowNull: false
            }
        });
    },

    async down(queryInterface) {
        await queryInterface.dropTable('applications');
    }
};
