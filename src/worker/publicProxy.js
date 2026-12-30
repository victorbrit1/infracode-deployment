'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);

function createPublicProxyManager({ models, network, volume,
  image = 'infracode-deployment:dev', execImpl = exec } = {}) {
  async function command(args) {
    return execImpl('docker', args, { timeout: 30000, maxBuffer: 1024 * 1024 });
  }
  return async function ensurePublicProxy(applicationId) {
    if (!/^[0-9a-f-]{36}$/.test(applicationId)) throw new Error('ID inválido.');
    if (!network || !volume) throw new Error('Rede e volume do proxy não configurados.');
    const name = `infracode-proxy-${applicationId}`;
    let info;
    try {
      const result = await command(['container', 'inspect', name]);
      info = JSON.parse(result.stdout)[0];
    } catch (error) {
      if (!/no such (object|container)/i.test(`${error.stderr || ''} ${error.message}`)) throw error;
    }
    if (!info) {
      await command(['run', '-d', '--name', name, '--restart', 'unless-stopped', '--no-healthcheck',
        '--label', 'infracode.managed=true', '--label', `infracode.application.id=${applicationId}`,
        '--label', 'infracode.role=public-proxy', '--network', network,
        '--publish', '8080', '--mount', `type=volume,source=${volume},target=/runtime/proxy,readonly`,
        '--env', `SINGLE_APPLICATION_ID=${applicationId}`, '--memory', '64m', '--cpus', '0.1',
        '--pids-limit', '64', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        image, 'node', 'src/worker/liveProxy.js']);
      const result = await command(['container', 'inspect', name]);
      info = JSON.parse(result.stdout)[0];
    }
    const labels = info.Config?.Labels || {};
    if (labels['infracode.managed'] !== 'true' || labels['infracode.application.id'] !== applicationId
      || labels['infracode.role'] !== 'public-proxy') throw new Error('Nome de proxy ocupado por outro recurso.');
    if (!info.State?.Running) throw new Error('Proxy público não está em execução.');
    const port = Number(info.NetworkSettings?.Ports?.['8080/tcp']?.[0]?.HostPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Porta pública indisponível.');
    const application = await models.Application.findOne({ where: { id: applicationId } });
    if (!application) throw new Error('Aplicação não encontrada.');
    await application.update({ publicPort: port });
    return port;
  };
}
module.exports = { createPublicProxyManager };
