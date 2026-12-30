'use strict';

// Validate the resolved Compose configuration, without printing environment values.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { services } = JSON.parse(fs.readFileSync(0, 'utf8'));
const apiUsers = services.back.environment.INFRACODE_DEPLOY_USERS;
const workerUsers = services.worker.environment.INFRACODE_DEPLOY_USERS;
assert.ok(typeof apiUsers === 'string' && apiUsers.trim(), 'Defina uma lista de autorização para validar o Compose.');
assert.equal(workerUsers, apiUsers, 'API e worker precisam receber a mesma lista INFRACODE_DEPLOY_USERS.');
console.log('Compose: autorização de deploy compartilhada entre API e worker.');
