'use strict';

function validateDeploymentSettings(body = {}) {
  const branch = typeof body?.branch === 'string' ? body.branch.trim() : '';
  const port = body?.port;
  const errors = {};
  if (!branch || branch.length > 255 || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(branch)
    || branch.includes('..') || branch.includes('//') || branch.endsWith('/')
    || branch.split('/').some((part) => part.endsWith('.') || part.endsWith('.lock'))) {
    errors.branch = 'Informe uma branch válida, como main, dev ou release/v1.';
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.port = 'Informe uma porta interna entre 1 e 65535.';
  }
  return { errors, data: { deploymentBranch: branch, deploymentPort: port } };
}

module.exports = { validateDeploymentSettings };
