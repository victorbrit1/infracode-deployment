'use strict';

const { randomUUID } = require('node:crypto');
const { Op } = require('sequelize');

function createWebhookTestModels() {
  const stores = {};
  const models = {};
  for (const name of ['User', 'Session', 'LoginEvent', 'Application', 'Deployment', 'DeploymentConfig', 'ApplicationWebhook', 'WebhookDelivery']) {
    const records = new Map();
    stores[name] = records;
    const primaryKey = name === 'ApplicationWebhook' ? 'applicationId' : 'id';
    const matches = (record, where) => Object.entries(where).every(([key, expected]) => {
      if (expected && typeof expected === 'object' && Op.gt in expected) return record[key] > expected[Op.gt];
      if (expected && typeof expected === 'object' && Op.lte in expected) return record[key] <= expected[Op.lte];
      return record[key] === expected;
    });
    const wrap = record => ({ ...record,
      async update(fields) { Object.assign(record, fields, { updatedAt: new Date() }); Object.assign(this, record); return this; },
      async destroy() { records.delete(record[primaryKey]); },
    });
    let sequence = 0;
    models[name] = {
      async create(data) {
        const defaults = {
          Session: { revokedAt: null, lastSeenAt: new Date() },
          Application: { activeOperationId: null, activeDeploymentId: null, deploymentBranch: 'main', deploymentPort: 80 },
          WebhookDelivery: { sequence: ++sequence, status: 'pending', deploymentId: null, reason: null },
        };
        const record = { id: randomUUID(), createdAt: new Date(), updatedAt: new Date(), ...defaults[name], ...data };
        records.set(record[primaryKey], record);
        return wrap(record);
      },
      async findAll({ where = {}, order = [], limit } = {}) {
        let result = [...records.values()].filter(record => matches(record, where));
        result.sort((a, b) => {
          for (const [field, direction] of order) {
            if (a[field] > b[field]) return direction === 'ASC' ? 1 : -1;
            if (a[field] < b[field]) return direction === 'ASC' ? -1 : 1;
          }
          return 0;
        });
        if (limit) result = result.slice(0, limit);
        const wrapped = result.map(wrap);
        if (name === 'Session') for (const item of wrapped) item.user = await models.User.findOne({ where: { id: item.userId } });
        return wrapped;
      },
      async findOne(options) { return (await this.findAll(options))[0] || null; },
      async update(fields, options) {
        const result = await this.findAll(options);
        for (const record of result) await record.update(fields);
        return [result.length];
      },
      async destroy(options) {
        const result = await this.findAll(options);
        for (const record of result) records.delete(record[primaryKey]);
        return result.length;
      },
    };
  }
  let queue = Promise.resolve();
  models.sequelize = {
    async transaction(work) {
      const result = queue.then(() => work({ LOCK: { UPDATE: 'UPDATE' } }));
      queue = result.catch(() => {});
      return result;
    },
  };
  models.stores = stores;
  return models;
}

module.exports = { createWebhookTestModels };
