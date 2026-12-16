'use strict';

module.exports = (sequelize, DataTypes) => {
    const Application = sequelize.define('Application', {
        id: {
            type: DataTypes.UUID,
            defaultValue: DataTypes.UUIDV4,
            primaryKey: true
        },
        name: {
            type: DataTypes.STRING(80),
            allowNull: false
        },
        description: {
            type: DataTypes.STRING(300),
            allowNull: false,
            defaultValue: ''
        },
        repositoryUrl: {
            type: DataTypes.STRING(255),
            allowNull: true
        }
    }, {
        tableName: 'applications'
    });

    return Application;
};
