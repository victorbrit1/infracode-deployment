# Rollback de Aplicações no InfraCode

Este documento descreve a arquitetura, o fluxo operacional, as garantias de segurança, as limitações de banco de dados e os pré-requisitos pendentes para a funcionalidade de rollback do InfraCode.

## Arquitetura implementada

### 1. Persistência (Migrações Sequelize + Models)
- `deployment_configs` (`DeploymentConfig`): armazena snapshots de variáveis de ambiente/configuração criptografados em repouso com **AES-256-GCM** e checksum SHA-256, mantendo apenas os nomes das variáveis (`env_keys`) para consulta. Credenciais nunca são gravadas em texto aberto no histórico nem retornadas pela API.
- `deployments` (`Deployment`): histórico completo de operações (`deploy` e `rollback`), contendo:
  - `id`, `application_id`, `operation_type`, `source_deployment_id` (referência à versão de origem no rollback), `previous_active_deployment_id`, `requested_by_user_id`.
  - `branch`, `commit_sha` (SHA completo de 40 caracteres), `image_tag`, `image_ref` (ID ou digest `sha256:...` imutável), `image_digest`.
  - `container_name`, `container_id`, `status` (`queued`, `running`, `verifying`, `switching`, `succeeded`, `failed`, `canceled`).
  - `runtime_config` (somente metadados não sensíveis: porta interna, caminho de healthcheck, limites de memória/CPU/PIDs e lista de nomes de chaves de ambiente) e `config_secret_ref` (FK para `deployment_configs`).
  - `schema_version`, `schema_compatibility` (`compatible`, `breaking`, `unknown`), `schema_notes` e `recovery_procedure`.
  - `idempotency_key` (única por `(application_id, idempotency_key)`), `error_code`, `error_message`, `logs` sanitizados, `worker_id`, `lease_expires_at`, `started_at`, `finished_at`.
- `applications` (`Application`): adicionados `activeDeploymentId` (versão confirmada em atendimento) e `activeOperationId` (exclusão mútua por aplicação).

### 2. API HTTP (`src/api/controllers/rollbackController.js`)
Endpoints autenticados (`requireAuth`) e restritos ao proprietário da aplicação:
- `GET /api/applications/:id/deployments`: lista histórico, versão ativa, operação em andamento, elegibilidade de cada versão e aviso de banco de dados.
- `GET /api/applications/:id/deployments/:deploymentId`: consulta status e logs sanitizados de uma operação específica.
- `POST /api/applications/:id/rollbacks`: valida autenticação, propriedade, vínculo da versão, elegibilidade, confirmação explícita, ciência do aviso de banco, compatibilidade de schema, idempotência (`Idempotency-Key`) e exclusão mútua (`activeOperationId`). Registra um novo registro em `deployments` com status `queued` (`202 Accepted`) e **não** executa Docker dentro da requisição HTTP.

### 3. Worker dedicado (`src/worker/`)
- `src/worker/index.js`: processo separado (`npm run worker`) que consulta operações `queued` e executa recuperação periódica.
- `src/worker/dockerClient.js`: executa `docker` via `child_process.execFile` (sem shell), valida todos os identificadores e aplica labels obrigatórias:
  - `infracode.managed=true`
  - `infracode.application.id=<id>`
  - `infracode.deployment.id=<id>`
  - `infracode.commit=<sha completo>`
  - Antes de parar/remover qualquer container ou imagem, inspeciona o recurso e bloqueia a ação caso as labels não comprovem propriedade do InfraCode e daquela aplicação.
  - Aplica limites de tempo, memória (`--memory`), CPU (`--cpus`), processos (`--pids-limit`) e `--stop-timeout`.
  - Passa segredos descriptografados em memória via `--env-file` temporário (`0600`) removido imediatamente após `docker run`, nunca na linha de comando nem nos logs.
  - Nunca executa `docker system prune` nem `docker rm -v` (volumes e dados são preservados).
- `src/worker/healthcheck.js`: valida que o container permanece rodando e responde HTTP `2xx`/`3xx` dentro do timeout configurado.
- `src/worker/proxyAdapter.js`: escreve configuração upstream e estado do proxy de forma atômica (arquivo temporário + `rename`) e restaura o estado anterior se o comando de reload falhar.
- `src/worker/rollbackExecutor.js`: executa o pipeline completo, aplica política de retenção (preservando versão ativa, versões em andamento e as últimas `INFRACODE_RETAIN_VERSIONS` versões bem-sucedidas) e recupera operações interrompidas após reinício do worker (inclusive reconciliando quedas entre a troca do proxy e a atualização do banco).

## Falhas após a troca de tráfego

Se a confirmação da ativação no banco falhar, o worker consulta o estado persistido.
Se o COMMIT já foi aplicado, preserva a versão ativa. Se o banco confirmar o estado
anterior, tenta restaurar o proxy antes de remover o container candidato.

Quando o banco ou a restauração do proxy não puderem ser confirmados, os containers
e o bloqueio da aplicação são preservados. A operação permanece em `switching`,
com código `STATE_RECONCILIATION_REQUIRED` quando for possível gravar o aviso.
O worker tenta reconciliar novamente após a expiração da lease. A recuperação
também preserva os containers se o destino do proxy estiver desconhecido.

Falhas de manutenção após uma ativação confirmada (por exemplo, retenção) são
registradas como avisos e não removem o container ativo nem desfazem o sucesso.

## Limitação sobre banco de dados das aplicações

**O rollback de imagem/container NÃO reverte migrações nem dados do banco de dados da aplicação.**

- Antes da confirmação no frontend e na API (`databaseWarningAcknowledged: true`), o usuário é explicitamente avisado dessa limitação.
- Se a versão alvo ou qualquer versão bem-sucedida posterior até a versão ativa estiver marcada com `schemaCompatibility = 'breaking'`, a API bloqueia o rollback (`409 SCHEMA_INCOMPATIBLE`) até que o operador informe explicitamente o procedimento de recuperação (`recoveryProcedure` com mínimo de 10 caracteres) e confirme (`databaseRecoveryAcknowledged: true`).
- Reversão automática de banco de dados não faz parte desta funcionalidade.

## Configuração necessária para executar o worker

Variáveis de ambiente suportadas pelo worker:
- `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`: acesso ao MySQL do InfraCode.
- `INFRACODE_CONFIG_KEY`: chave secreta (mínimo 16 caracteres, recomendado >= 32) usada para criptografar/descriptografar `deployment_configs`.
- `INFRACODE_DOCKER_NETWORK`: rede Docker dedicada às aplicações gerenciadas (ex.: `infracode-apps`).
- `INFRACODE_PROXY_CONFIG_DIR`: diretório onde o worker grava os arquivos `app-<id>.conf` e `app-<id>.json`.
- `INFRACODE_PROXY_RELOAD_CMD`: comando opcional em formato array JSON para recarregar o proxy (ex.: `["nginx","-s","reload"]`).
- `INFRACODE_RETAIN_VERSIONS`: número de versões bem-sucedidas retidas por aplicação (padrão: `3`).
- `INFRACODE_WORKER_POLL_MS`: intervalo de polling em ms (padrão: `2000`).
- `INFRACODE_WORKER_LEASE_MS`: tempo de lease para recuperação de crash em ms (padrão: `60000`).

## Pré-requisitos restantes para operação ponta a ponta na VPS

A funcionalidade de rollback está implementada na API, banco (migrações), worker e frontend, **porém depende de dois componentes externos ainda pendentes no projeto para operar com deploys reais na VPS**:

1. **Executor de deploy inicial (build e publicação)**: a branch `dev` ainda não executa clone/build de repositórios nem cria os registros iniciais `succeeded` em `deployments` com digest de imagem Docker (existe apenas um protótipo `cloneRepo.js` na branch `origin/worker`).
2. **Ativação do worker e do proxy reverso dinâmico na infraestrutura da VPS**: o `docker-compose.yml` atual publica apenas `db`, `migrate`, `back` e `front` (Nginx estático para o próprio InfraCode). Para tráfego real das aplicações cadastradas, ainda será necessário habilitar (com autorização explícita na VPS) o serviço `worker` com acesso controlado ao Docker e um proxy reverso dinâmico lendo os arquivos gerados em `INFRACODE_PROXY_CONFIG_DIR` na rede Docker isolada das aplicações.
