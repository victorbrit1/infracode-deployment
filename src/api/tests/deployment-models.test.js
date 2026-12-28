'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const models = require('../models');

for (const name of ['Deployment', 'DeploymentConfig']) {
  test(`${name} maps camelCase timestamps to the existing SQL columns`, () => {
    const model = models[name];
    assert.equal(model.rawAttributes.createdAt.field, 'created_at');
    assert.equal(model.rawAttributes.updatedAt.field, 'updated_at');
    const query = models.sequelize.getQueryInterface().queryGenerator.selectQuery(
      model.getTableName(),
      { order: [['createdAt', 'DESC']] },
      model,
    );
    assert.match(query, /ORDER BY `\w+`\.`created_at` DESC/);
    assert.doesNotMatch(query, /ORDER BY `\w+`\.`createdAt`/);
    const record = model.build({ createdAt: new Date('2026-12-22T00:00:00Z') });
    assert.equal(record.createdAt.toISOString(), '2026-12-22T00:00:00.000Z');
  });
}
