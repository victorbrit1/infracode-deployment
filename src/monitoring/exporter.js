'use strict';
const http = require('node:http');

function dockerGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get({ socketPath: process.env.DOCKER_SOCKET || '/var/run/docker.sock', path: `/v1.44${url}` }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; if (body.length > 4 * 1024 * 1024) req.destroy(new Error('Resposta Docker muito grande.')); });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('Docker indisponível.'));
        try { resolve(JSON.parse(body)); } catch { reject(new Error('Resposta Docker inválida.')); }
      });
      res.on('error', reject);
    });
    req.setTimeout(3000, () => req.destroy(new Error('Timeout Docker.')));
    req.on('error', reject);
  });
}
function escapeLabel(value) { return String(value).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"'); }
const definitions = {
  up: ['gauge', 'Container em execução (1) ou parado (0).'],
  cpu_percent: ['gauge', 'CPU; 100 corresponde a um núcleo completo.'],
  memory_bytes: ['gauge', 'Memória sem cache inativo de arquivos.'],
  memory_limit_bytes: ['gauge', 'Limite de memória reportado pelo Docker.'],
  network_receive_bytes_total: ['counter', 'Bytes recebidos nas interfaces do container.'],
  network_transmit_bytes_total: ['counter', 'Bytes enviados nas interfaces do container.'],
  disk_read_bytes_total: ['counter', 'Bytes lidos em dispositivos de bloco, não espaço ocupado.'],
  disk_write_bytes_total: ['counter', 'Bytes escritos em dispositivos de bloco.'],
  pids: ['gauge', 'Processos reportados pelo Docker.'],
};
function containerValues(stats, previous) {
  const cpu = stats.cpu_stats || {};
  const before = previous || stats.precpu_stats || {};
  const cpuDelta = Number(cpu.cpu_usage?.total_usage || 0) - Number(before.cpu_usage?.total_usage || 0);
  const systemDelta = Number(cpu.system_cpu_usage || 0) - Number(before.system_cpu_usage || 0);
  const cores = Number(cpu.online_cpus || cpu.cpu_usage?.percpu_usage?.length || 1);
  const memory = stats.memory_stats || {};
  const nets = Object.values(stats.networks || {});
  const io = stats.blkio_stats?.io_service_bytes_recursive || [];
  return {
    cpu_percent: before.system_cpu_usage > 0 && systemDelta > 0 && cpuDelta >= 0 ? cpuDelta / systemDelta * cores * 100 : 0,
    memory_bytes: Math.max(0, Number(memory.usage || 0) - Number(memory.stats?.inactive_file || memory.stats?.total_inactive_file || 0)),
    memory_limit_bytes: Number(memory.limit || 0),
    network_receive_bytes_total: nets.reduce((sum, net) => sum + Number(net.rx_bytes || 0), 0),
    network_transmit_bytes_total: nets.reduce((sum, net) => sum + Number(net.tx_bytes || 0), 0),
    disk_read_bytes_total: io.filter((item) => item.op?.toLowerCase() === 'read').reduce((sum, item) => sum + Number(item.value || 0), 0),
    disk_write_bytes_total: io.filter((item) => item.op?.toLowerCase() === 'write').reduce((sum, item) => sum + Number(item.value || 0), 0),
    pids: Number(stats.pids_stats?.current || 0),
  };
}
function createCollector({ request = dockerGet, project = process.env.COMPOSE_PROJECT_NAME || 'infracode-deployment', now = () => Date.now() } = {}) {
  const previous = new Map();
  return async function collect() {
    const lines = [];
    for (const [key, [type, help]] of Object.entries(definitions)) {
      lines.push(`# HELP infracode_container_${key} ${help}`, `# TYPE infracode_container_${key} ${type}`);
    }
    const all = new Map();
    for (const label of ['infracode.managed=true', 'infracode.monitor=true']) {
      const list = await request(`/containers/json?all=true&filters=${encodeURIComponent(JSON.stringify({ label: [label] }))}`);
      for (const container of list) {
        const labels = container.Labels || {};
        const own = labels['infracode.managed'] === 'true'
          || (labels['infracode.monitor'] === 'true' && labels['com.docker.compose.project'] === project);
        if (own && /^[a-f0-9]{12,64}$/.test(container.Id)) all.set(container.Id, container);
      }
    }
    let success = true;
    const queue = [...all.values()];
    const seen = new Set(all.keys());
    for (const id of previous.keys()) if (!seen.has(id)) previous.delete(id);
    async function consume() {
      while (queue.length) {
        const container = queue.shift();
        const labels = container.Labels || {};
        const series = Object.entries({ container: (container.Names?.[0] || container.Id.slice(0, 12)).replace(/^\//, ''),
          container_id: container.Id.slice(0, 12), application_id: labels['infracode.application.id'] || 'platform',
          role: labels['infracode.role'] || labels['com.docker.compose.service'] || 'application',
        }).map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(',');
        lines.push(`infracode_container_up{${series}} ${container.State === 'running' ? 1 : 0}`);
        if (container.State !== 'running') { previous.delete(container.Id); continue; }
        try {
          const stats = await request(`/containers/${container.Id}/stats?stream=false&one-shot=true`);
          const values = containerValues(stats, previous.get(container.Id));
          previous.set(container.Id, stats.cpu_stats);
          for (const [key, value] of Object.entries(values)) lines.push(`infracode_container_${key}{${series}} ${Number.isFinite(value) ? value : 0}`);
        } catch { success = false; }
      }
    }
    await Promise.all(Array.from({ length: 4 }, consume));
    lines.push('# TYPE infracode_exporter_collection_success gauge', `infracode_exporter_collection_success ${success ? 1 : 0}`,
      '# TYPE infracode_exporter_last_collection_timestamp_seconds gauge', `infracode_exporter_last_collection_timestamp_seconds ${now() / 1000}`);
    return lines.join('\n') + '\n';
  };
}
function startExporter() {
  const collect = createCollector();
  let body = 'infracode_exporter_collection_success 0\n';
  let stopped = false;
  let timer;
  const tick = async () => {
    try { body = await collect(); }
    catch { body = 'infracode_exporter_collection_success 0\n'; console.error('Coleta Docker indisponível.'); }
    if (!stopped) timer = setTimeout(tick, 15000);
  };
  tick();
  const server = http.createServer((req, res) => {
    if (req.url !== '/metrics' && req.url !== '/health') { res.writeHead(404).end(); return; }
    if (req.url === '/health') { res.end('ok'); return; }
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.end(body);
  });
  server.listen(9400, '0.0.0.0');
  const shutdown = () => { stopped = true; clearTimeout(timer); server.close(); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}
if (require.main === module) startExporter();
module.exports = { dockerGet, containerValues, createCollector, escapeLabel, startExporter };
