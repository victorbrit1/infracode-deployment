'use strict';

const { DOCKER_LABELS, parseRuntimeConfig } = require('../api/utils/rollback');

// Run only from the worker holding the global lock, outside operation execution.
// Old public proxy containers already accept DNS names in the shared route file.
async function repairLegacyProxyRoutes({ models, dockerClient, proxyAdapter }) {
  const result = { repaired: 0, failed: 0 };
  const applications = await models.Application.findAll({ where: { activeOperationId: null } });
  for (const app of applications) {
    if (!app.activeDeploymentId) continue;
    try {
      const deployment = await models.Deployment.findOne({ where: { id: app.activeDeploymentId, applicationId: app.id, status: 'succeeded' } });
      if (!deployment?.containerName) continue;
      const route = await proxyAdapter.getActiveTarget(app.id);
      // Never replace a candidate route or reconstruct a missing/uncertain route.
      if (route?.applicationId !== app.id || route.deploymentId !== deployment.id || route.containerName !== deployment.containerName || route.host === deployment.containerName) continue;
      const container = await dockerClient.inspectContainer(deployment.containerId || deployment.containerName);
      if (!container?.running || container.name !== deployment.containerName ||
        container.labels[DOCKER_LABELS.MANAGED] !== 'true' ||
        container.labels[DOCKER_LABELS.APPLICATION_ID] !== app.id ||
        container.labels[DOCKER_LABELS.DEPLOYMENT_ID] !== deployment.id) continue;
      const runtime = parseRuntimeConfig(deployment.runtimeConfig, app.deploymentPort);
      const endpoint = await dockerClient.getContainerEndpoint(container.id || container.name, runtime.port);
      if (endpoint.host !== deployment.containerName) continue;
      await proxyAdapter.switchTraffic({ applicationId: app.id, deploymentId: deployment.id,
        containerName: deployment.containerName, host: endpoint.host, port: runtime.port });
      result.repaired += 1;
    } catch { result.failed += 1; }
  }
  return result;
}

module.exports = { repairLegacyProxyRoutes };
