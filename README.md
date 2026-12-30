# InfraCode

Plataforma para cadastrar projetos GitHub, construir imagens Docker, publicar
aplicações HTTP e consultar versões para rollback. Projetos com MySQL podem
receber banco privado, credenciais geradas e volume persistente.

## Documentação

| Guia | Conteúdo |
| --- | --- |
| [Arquitetura](docs/arquitetura.md) | Serviços, redes, armazenamento e fluxo de publicação |
| [Configuração](docs/configuracao.md) | Variáveis da plataforma e configurações dos projetos |
| [API](docs/api.md) | Autenticação, aplicações, deploy e rollback |
| [Deploy gerenciado](docs/deploy-gerenciado.md) | Publicar projetos e provisionar MySQL |
| [CI/CD](docs/deploy-automatico.md) | Atualizar o próprio InfraCode pelo GitHub Actions |
| [Webhooks](docs/webhooks.md) | Publicar automaticamente os projetos a cada push |
| [Rollback](docs/rollback.md) | Retorno de versões, recuperação e limites do banco |
| [Operação e diagnóstico](docs/operacao.md) | Logs, verificações e erros conhecidos |
| [Monitoramento](docs/monitoramento.md) | Grafana, Prometheus e recursos dos containers |

## Stack e estrutura

- Node.js 24, Express, Sequelize e MySQL 8.
- Frontend HTML/CSS/JavaScript, servido pelo Nginx.
- Docker Compose, worker separado e Docker Buildx.
- GitHub Actions para testes e atualização da plataforma via SSH.

```text
src/api/       API, models, migrações e testes
src/front/     Interface, servidor de desenvolvimento e favicon
src/worker/    Builds, MySQL privado, proxies e recuperação
scripts/       Atualização da VPS e integração do CI
docs/          Guias operacionais e técnicos
```

## Executar com Docker

Requer Git, Docker Engine com containers Linux e Docker Compose com suporte a
profiles. Execute os comandos dentro da pasta do repositório.

```bash
git clone --branch main https://github.com/victorbrit1/infracode-deployment.git
cd infracode-deployment
cp .env.example .env
```

O `cp` acima é apenas para a primeira instalação. Se já existe `.env`, preserve-o.
Configure as credenciais `DB_*`. Para publicar projetos, configure também:

```dotenv
INFRACODE_CONFIG_KEY=UMA_CHAVE_ALEATORIA_DE_PELO_MENOS_32_CARACTERES
INFRACODE_DEPLOY_USERS=seu-email-cadastrado@exemplo.com
```

Para gerar uma chave usando Node.js:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Guarde a chave fora do Git. Não a substitua se já houver snapshots criptografados.
Em Linux, restrinja a leitura do arquivo com `chmod 600 .env`.

Somente o workspace:

```bash
docker compose up -d --build
```

Workspace com publicação de projetos:

```bash
docker compose --profile deploy up -d --build
docker compose --profile deploy ps -a
```

Abra `http://localhost:5173` ou `http://IP_DA_VPS:5173`.
Cadastre sua conta usando o mesmo e-mail de `INFRACODE_DEPLOY_USERS`.
As migrações da plataforma rodam antes da API; o serviço `migrate` finalizar
com `Exited (0)` é o comportamento esperado.

## Primeiro projeto

1. Cadastre nome e URL de um repositório GitHub público.
2. Em **Deploy**, informe branch e porta interna. O projeto precisa de Dockerfile
   na raiz e deve escutar em `0.0.0.0`.
3. Informe outras variáveis em JSON. Se necessário, marque o MySQL gerenciado.
4. Clique em **Iniciar deploy** e consulte o **Histórico**.
5. Após a ativação, o painel exibe **Nome cadastrado :porta** e o link público.
6. Para publicar novos pushes automaticamente, ative **Deploy automático** e
   configure no GitHub a URL e o segredo exibidos. Consulte [Webhooks](docs/webhooks.md).

O endereço de um projeto é `http://IP_DA_VPS:PORTA/`. A porta do proxy é mantida
entre versões; a aplicação não precisa aceitar um prefixo de URL.

## Desenvolvimento e testes

Com Node.js e acesso a um MySQL configurado no `.env`:

```bash
npm ci
npm run db:migrate
node --watch src/api/server.js
```

Em outro terminal, `node src/front/server.mjs` inicia o frontend local.
Os comandos diretos acima usam a estrutura atual; os atalhos legados `npm run dev`
e `npm run front` ainda apontam para caminhos antigos no `package.json`.
Não inicie duas instâncias na mesma porta. No Compose, o MySQL da plataforma
não publica a porta 3306; um processo fora do Docker precisa de banco acessível
separadamente.

```bash
npm test
```

A suíte local combina mocks de MySQL/Docker, geração real de SQL e testes HTTP.
O CI também sobe a stack, consulta MySQL real, constrói a imagem do worker e
testa provisionamento, migração e persistência de um MySQL gerenciado.
Não confunda testes locais aprovados com validação de todos os projetos na VPS.

## Limites atuais

- Publicação de código apenas por usuários explicitamente autorizados. O worker
  acessa o daemon Docker e não é um sandbox para repositórios hostis.
- Apenas repositórios públicos com Dockerfile; o Compose do projeto não é executado.
- Suporte de banco gerenciado restrito a MySQL. Volumes arbitrários da aplicação,
  comandos de inicialização sobrescritos e repositórios privados não são suportados.
- Push na `main` atualiza o InfraCode. Projetos cadastrados exigem ativar o deploy
  automático por aplicação e configurar o webhook no respectivo repositório.
- Rollback troca a versão da aplicação, não reverte dados ou migrações do banco.
- TLS, domínio, regras de firewall e backups dependem da infraestrutura do operador.
- Aplicações com histórico não podem ser apagadas pelo endpoint comum; isso
  protege os recursos persistentes e a auditoria.
