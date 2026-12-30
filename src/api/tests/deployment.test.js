'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validateDeploymentSettings } = require('../utils/deployment');

test('accepts branch names and valid internal ports', () => {
  for (const branch of ['main', 'dev', 'release/v1.2', 'feature/my-app']) {
    const result = validateDeploymentSettings({ branch: ` ${branch} `, port: 8080 });
    assert.deepEqual(result.errors, {});
    assert.deepEqual(result.data, { deploymentBranch: branch, deploymentPort: 8080 });
  }
});

test('rejects invalid branches and ports', () => {
  for (const branch of ['', '-main', '../main', 'a//b', 'a.lock', 'a./b', 'main; command', 'a'.repeat(256)]) {
    assert.ok(validateDeploymentSettings({ branch, port: 3000 }).errors.branch);
  }
  for (const port of [0, 65536, -1, 1.5, '3000', null, true]) {
    assert.ok(validateDeploymentSettings({ branch: 'main', port }).errors.port);
  }
  assert.ok(validateDeploymentSettings(null).errors.branch);
});
