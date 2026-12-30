'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');

const execFileAsync = promisify(execFile);

/**
 * Valida se a URL do repositório é HTTPS válida (evita injeção de comandos).
 */
function validarRepositoryUrl(repositoryUrl) {
  if (!repositoryUrl || typeof repositoryUrl !== 'string') {
    throw new Error('A aplicação não possui repositoryUrl cadastrado.');
  }

  const trimmed = repositoryUrl.trim();
  const isHttpsGit = /^https:\/\/github\.com\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+(?:\.git)?$/.test(trimmed);

  if (!isHttpsGit) {
    throw new Error(`URL de repositório inválida ou não suportada: ${trimmed}`);
  }

  return trimmed;
}

/**
 * Baixa o código do repositório de uma aplicação cadastrada.
 * Aceita o objeto retornado pelo model Application do Sequelize.
 */
async function cloneApplicationRepo(application, baseDir = path.resolve(process.cwd(), 'workspaces'), { execImpl = execFileAsync } = {}) {
  if (!application || !application.id) {
    throw new Error('Objeto de aplicação inválido.');
  }

  const repoUrl = validarRepositoryUrl(application.repositoryUrl);
  const requestedCommitSha = application.requestedCommitSha;
  if (requestedCommitSha !== undefined && !/^[a-f0-9]{40}$/.test(requestedCommitSha)) throw new Error('Commit solicitado inválido.');
  const branch = (application.deploymentBranch || 'main').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(branch) || branch.includes('..')) throw new Error('Branch inválida.');
  if (!/^[a-zA-Z0-9-]+$/.test(String(application.id))) throw new Error('ID inválido.');
  const deployId = new Date().toISOString().replace(/[:.]/g, '-');
  const workDir = path.join(baseDir, String(application.id), deployId);

  // Garante um diretório limpo para este deploy
  await fs.rm(workDir, { recursive: true, force: true });
  await fs.mkdir(workDir, { recursive: true });

  try {
  const { stdout, stderr } = await execImpl('git', [
    'clone',
    '--depth', '1',
    '--branch', branch,
    repoUrl,
    workDir,
  ], { timeout: 120000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

  if (requestedCommitSha) {
    await execImpl('git', ['-C', workDir, 'fetch', '--depth', '1', 'origin', requestedCommitSha],
      { timeout: 120000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    await execImpl('git', ['-C', workDir, 'checkout', '--detach', requestedCommitSha], { timeout: 10000 });
  }

  const { stdout: commitShaRaw } = await execImpl('git', [
    '-C', workDir,
    'rev-parse', 'HEAD',
  ], { timeout: 10000 });

  const commitSha = commitShaRaw.trim();
  if (requestedCommitSha && commitSha !== requestedCommitSha) throw new Error('O checkout não corresponde ao commit recebido no webhook.');

  // Verifica se o repositório já traz Dockerfile (útil para a etapa 2)
  const hasDockerfile = await fs
    .access(path.join(workDir, 'Dockerfile'))
    .then(() => true)
    .catch(() => false);

  return {
    applicationId: application.id,
    name: application.name,
    repositoryUrl: repoUrl,
    branch,
    port: application.deploymentPort,
    deployId,
    commitSha,
    workDir,
    hasDockerfile,
    logs: [stdout, stderr].filter(Boolean).join('\n'),
  };
  } catch (error) {
    await fs.rm(workDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Busca a aplicação pelo ID no banco (Sequelize) e executa a clonagem.
 */
async function cloneByApplicationId(models, applicationId, baseDir) {
  const application = await models.Application.findByPk(applicationId);

  if (!application) {
    throw new Error(`Aplicação com id "${applicationId}" não encontrada.`);
  }

  return cloneApplicationRepo(application, baseDir);
}

module.exports = {
  validarRepositoryUrl,
  cloneApplicationRepo,
  cloneByApplicationId,
};
