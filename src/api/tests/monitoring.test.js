'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { containerValues, createCollector, escapeLabel } = require('../../monitoring/exporter');
const stats = {
  cpu_stats: { cpu_usage: { total_usage: 300 }, system_cpu_usage: 2000, online_cpus: 4 },
  precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
  memory_stats: { usage: 4096, limit: 8192, stats: { inactive_file: 1024 } },
  networks: { eth0: { rx_bytes: 100, tx_bytes: 200 } },
  blkio_stats: { io_service_bytes_recursive: [{ op: 'Read', value: 10 }, { op: 'Write', value: 20 }] },
  pids_stats: { current: 5 },
};
test('resource metrics calculate CPU, uncached memory and cumulative I/O', () => {
  const values = containerValues(stats);
  assert.equal(values.cpu_percent, 80);
  assert.equal(values.memory_bytes, 3072);
  assert.equal(values.memory_limit_bytes, 8192);
  assert.equal(values.network_receive_bytes_total, 100);
  assert.equal(values.disk_write_bytes_total, 20);
  assert.equal(values.pids, 5);
  assert.equal(containerValues({}).cpu_percent, 0);
  assert.equal(containerValues({ memory_stats: { usage: 1, stats: { inactive_file: 2 } } }).memory_bytes, 0);
});
test('collector excludes foreign projects, deduplicates containers and skips stopped stats', async () => {
  const id = 'a'.repeat(64);
  const stopped = 'b'.repeat(64);
  let reads = 0;
  const list = [
    { Id: id, Names: ['/my-app'], State: 'running', Labels: { 'infracode.managed': 'true', 'infracode.application.id': 'app-1' } },
    { Id: stopped, Names: ['/migration'], State: 'exited', Labels: { 'infracode.monitor': 'true', 'com.docker.compose.project': 'mine' } },
    { Id: 'c'.repeat(64), Names: ['/professor'], State: 'running', Labels: { 'infracode.monitor': 'true', 'com.docker.compose.project': 'other' } },
    { Id: 'd'.repeat(64), Names: ['/unlabeled'], State: 'running', Labels: {} },
  ];
  const collect = createCollector({ project: 'mine', now: () => 42000, request: async (url) => {
    if (url.startsWith('/containers/json')) return list;
    assert.ok(url.startsWith(`/containers/${id}/stats`));
    reads++;
    return stats;
  } });
  const result = await collect();
  assert.equal(reads, 1);
  assert.match(result, /infracode_container_cpu_percent\{[^\n]+\} 80/);
  assert.match(result, /container="migration"[^\n]+\} 0/);
  assert.match(result, /infracode_exporter_collection_success 1/);
  assert.doesNotMatch(result, /professor|unlabeled/);
});
test('collector reports collection errors without disclosing Docker error contents', async () => {
  const collect = createCollector({ request: async (url) => {
    if (url.startsWith('/containers/json')) return [{ Id: 'a'.repeat(64), Names: ['/app'], State: 'running', Labels: { 'infracode.managed': 'true' } }];
    throw new Error('sensitive-daemon-message');
  } });
  const result = await collect();
  assert.match(result, /infracode_exporter_collection_success 0/);
  assert.doesNotMatch(result, /sensitive-daemon-message/);
  assert.equal(escapeLabel('a"b\nc\\d'), 'a\\"b\\nc\\\\d');
});
