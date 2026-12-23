'use strict';

const defaultModels = require('../models');
const { validateApplication } = require('../utils/validation');
const { validateDeploymentSettings } = require('../utils/deployment');

// createdAt em milissegundos, igual ao Date.now() que o front usa para ordenar
const serialize = (application) => ({
  id: application.id,
  name: application.name,
  description: application.description,
  repositoryUrl: application.repositoryUrl,
  deploymentBranch: application.deploymentBranch,
  deploymentPort: application.deploymentPort,
  activeDeploymentId: application.activeDeploymentId ?? null,
  activeOperationId: application.activeOperationId ?? null,
  createdAt: new Date(application.createdAt).getTime(),
});

function createApplicationController(models = defaultModels) {
  const { Application } = models;

  return {
    async configureDeploy(req, res) {
      const application = await Application.findOne({
        where: { id: req.params.id, userId: req.user.id },
      });
      if (!application) return res.status(404).json({ error: 'Aplicação não encontrada.' });
      if (!application.repositoryUrl) {
        return res.status(400).json({ error: 'Vincule um repositório antes de configurar o deploy.' });
      }
      const { errors, data } = validateDeploymentSettings(req.body);
      if (Object.keys(errors).length) return res.status(400).json({ errors });
      await application.update(data);
      return res.json(serialize(application));
    },

    async remove(req, res) {
      const application = await Application.findOne({
        where: { id: req.params.id, userId: req.user.id },
      });
      if (!application) {
        return res.status(404).json({ error: 'Aplicação não encontrada.' });
      }
      await application.destroy();
      return res.status(204).end();
    },

    // Cadastrar aplicação vinculada ao usuário logado
    async create(req, res) {
      const { errors, data } = validateApplication(req.body);
      if (Object.keys(errors).length) {
        return res.status(400).json({ errors });
      }

      const application = await Application.create({
        ...data,
        userId: req.user.id,
      });
      return res
        .status(201)
        .location(`/api/applications/${application.id}`)
        .json(serialize(application));
    },

    // Listar apenas as aplicações do usuário logado (mais recentes primeiro)
    async list(req, res) {
      const applications = await Application.findAll({
        where: { userId: req.user.id },
        order: [['createdAt', 'DESC']],
      });
      return res.json(applications.map(serialize));
    },

    // Buscar uma aplicação do usuário logado
    async show(req, res) {
      const application = await Application.findOne({
        where: { id: req.params.id, userId: req.user.id },
      });
      if (!application) {
        return res.status(404).json({ error: 'Aplicação não encontrada.' });
      }
      return res.json(serialize(application));
    },

    // Atualizar / vincular repositório de uma aplicação do usuário logado
    async update(req, res) {
      const application = await Application.findOne({
        where: { id: req.params.id, userId: req.user.id },
      });
      if (!application) {
        return res.status(404).json({ error: 'Aplicação não encontrada.' });
      }

      const { errors, data } = validateApplication(req.body);
      if (Object.keys(errors).length) {
        return res.status(400).json({ errors });
      }

      await application.update(data);
      return res.json(serialize(application));
    },
  };
}

const defaultController = createApplicationController();

module.exports = Object.assign(defaultController, { createApplicationController });
