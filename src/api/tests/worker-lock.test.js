'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { acquireWorkerLock } = require('../../worker/workerLock');
test('worker ownership is exclusive, released on shutdown and lost on connection failure', async () => {
  let owner;
  let lastConnection;
  let releases = 0;
  const db = { connectionManager: {
    async getConnection() {
      const connection = new EventEmitter();
      lastConnection = connection;
      connection.promise = () => ({ async query(sql) {
        if (sql.includes('GET_LOCK')) {
          if (owner) return [[{ acquired: 0 }]];
          owner = connection;
          return [[{ acquired: 1 }]];
        }
        if (sql.includes('RELEASE_LOCK') && owner === connection) owner = null;
        return [[]];
      } });
      return connection;
    },
    async releaseConnection() { releases++; },
  } };
  let lost = false;
  const release = await acquireWorkerLock(db, () => { lost = true; });
  const first = lastConnection;
  try {
    await assert.rejects(acquireWorkerLock(db), /Outro worker/);
    first.emit('error', new Error('Disconnected'));
    assert.equal(lost, true);
  } finally { await release(); }
  const nextRelease = await acquireWorkerLock(db);
  await nextRelease();
  assert.equal(releases, 3);
});
