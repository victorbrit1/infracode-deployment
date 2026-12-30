'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { prepareDeployment } = require('../../worker/buildDeployment');
for (const fail of [false, true]) {
  test(`build captures immutable image and cleans its isolated builder (failure=${fail})`, async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-build-'));
    const calls = [];
    const operation = { id: '11111111-1111-4111-8111-111111111111', branch: 'dev',
      runtimeConfig: JSON.stringify({ repositoryUrl: 'https://github.com/org/repo' }),
      async update(fields) { Object.assign(this, fields); } };
    const application = { id: '22222222-2222-4222-8222-222222222222', get: () => ({}) };
    const run = prepareDeployment(operation, application, {
      cloneImpl: async (app) => {
        assert.equal(app.deploymentBranch, 'dev');
        assert.equal(app.repositoryUrl, 'https://github.com/org/repo');
        return { workDir: dir, hasDockerfile: true, commitSha: 'a'.repeat(40) };
      },
      execImpl: async (bin, args, options) => {
        calls.push({ bin, args, options });
        if (args[1] === 'build' && fail) throw new Error('Build failed');
        return { stdout: args[0] === 'image' ? `sha256:${'b'.repeat(64)}` : 'build-output', stderr: '' };
      },
    });
    if (fail) await assert.rejects(run, /Build failed/); else { await run; assert.match(operation.imageRef, /^sha256:/); }
    assert.ok(calls[0].args.includes('memory=512m,cpu-period=100000,cpu-quota=100000,restart-policy=no'));
    assert.ok(calls.some(({ args }) => args.includes('--load')));
    assert.ok(calls.at(-1).args.includes('rm'));
    await assert.rejects(fs.access(dir));
    assert.equal(calls.some(({ args }) => args[0] === 'run'), false);
  });
}

test('build rejects a checkout different from the webhook commit before invoking Docker', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-pinned-build-'));
  const calls = [];
  const operation = { id: '11111111-1111-4111-8111-111111111111', branch: 'main', commitSha: 'a'.repeat(40),
    runtimeConfig: JSON.stringify({ repositoryUrl: 'https://github.com/org/repo' }) };
  await assert.rejects(prepareDeployment(operation, { get: () => ({}) }, {
    cloneImpl: async app => {
      assert.equal(app.requestedCommitSha, operation.commitSha);
      return { workDir: dir, hasDockerfile: true, commitSha: 'b'.repeat(40) };
    },
    execImpl: async (bin, args) => { calls.push(args); },
  }), /não corresponde ao commit/);
  assert.equal(calls.some(args => args.includes('build')), false);
  await assert.rejects(fs.access(dir));
});
