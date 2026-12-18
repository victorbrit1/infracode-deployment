const { Application } = require('../models');
const { validateApplication } = require('../utils/validation');

// createdAt em milissegundos, igual ao Date.now() que o front usa para ordenar
const serialize = (application) => ({
    id: application.id,
    name: application.name,
    description: application.description,
    repositoryUrl: application.repositoryUrl,
    createdAt: new Date(application.createdAt).getTime()
});

module.exports = {
    // Cadastrar aplicação
    async create(req, res) {
        const { errors, data } = validateApplication(req.body);
        if (Object.keys(errors).length) {
            return res.status(400).json({ errors });
        }

        const application = await Application.create(data);
        return res
            .status(201)
            .location(`/api/applications/${application.id}`)
            .json(serialize(application));
    },

    // Listar aplicações (mais recentes primeiro)
    async list(req, res) {
        const applications = await Application.findAll({ order: [['createdAt', 'DESC']] });
        return res.json(applications.map(serialize));
    },

    // Buscar uma aplicação
    async show(req, res) {
        const application = await Application.findByPk(req.params.id);
        if (!application) {
            return res.status(404).json({ error: 'Aplicação não encontrada.' });
        }
        return res.json(serialize(application));
    },

    // Atualizar / vincular repositório
    async update(req, res) {
        const application = await Application.findByPk(req.params.id);
        if (!application) {
            return res.status(404).json({ error: 'Aplicação não encontrada.' });
        }

        const { errors, data } = validateApplication(req.body);
        if (Object.keys(errors).length) {
            return res.status(400).json({ errors });
        }

        await application.update(data);
        return res.json(serialize(application));
    }
};
