'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const { cloneApplicationRepo } = require('../../worker/cloneRepo');
const exec = promisify(execFile);

test('real Git checkout pins the webhook commit even after the branch advances', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-clone-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repository = path.join(root, 'source');
  await fs.mkdir(repository);
  const git = args => exec('git', ['-C', repository, ...args], { timeout: 10000 });
  await git(['init', '-b', 'main']);
  const commit = async content => {
    await fs.writeFile(path.join(repository, 'Dockerfile'), content);
    await git(['add', 'Dockerfile']);
    await git(['-c', 'user.name=InfraCode Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'test version']);
    return (await git(['rev-parse', 'HEAD'])).stdout.trim();
  };
  const first = await commit('FROM scratch\n# first version\n');
  const latest = await commit('FROM scratch\n# second version\n');
  const app = { id: randomUUID(), repositoryUrl: 'https://github.com/org/site', deploymentBranch: 'main', requestedCommitSha: first };
  const clone = await cloneApplicationRepo(app, path.join(root, 'workspaces'), {
    execImpl: (bin, args, options) => exec(bin, args.map(arg => arg === app.repositoryUrl ? pathToFileURL(repository).href : arg), options),
  });
  assert.notEqual(first, latest);
  assert.equal(clone.commitSha, first);
  assert.equal(clone.hasDockerfile, true);
  assert.match(await fs.readFile(path.join(clone.workDir, 'Dockerfile'), 'utf8'), /first version/);
});
