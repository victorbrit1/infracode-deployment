'use strict';
const assert = require('node:assert/strict');
if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('Teste exclusivo do CI.');
const base = 'http://127.0.0.1:3030';
const headers = { Authorization: `Basic ${Buffer.from(`admin:${process.env.GRAFANA_ADMIN_PASSWORD}`).toString('base64')}` };
async function get(url) {
  const res = await fetch(base + url, { headers, signal: AbortSignal.timeout(5000) });
  assert.equal(res.status, 200);
  return res.json();
}
(async () => {
  const dashboard = await get('/api/dashboards/uid/infracode-resources');
  assert.equal(dashboard.dashboard.panels.length, 12);
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      for (const query of ['up{job="infracode-containers"}', 'infracode_exporter_collection_success']) {
        const data = await get(`/api/datasources/proxy/uid/infracode-prometheus/api/v1/query?query=${encodeURIComponent(query)}`);
        assert.equal(data.data.result[0]?.value[1], '1');
      }
      const data = await get('/api/datasources/proxy/uid/infracode-prometheus/api/v1/query?query=infracode_container_memory_bytes');
      assert.ok(data.data.result.length > 0);
      console.log('Grafana, datasource, dashboard e métricas Docker reais verificados.');
      return;
    } catch { if (attempt === 29) throw new Error('Monitoramento não ficou disponível.'); }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
})().catch(() => { console.error('Validação de monitoramento falhou.'); process.exitCode = 1; });
