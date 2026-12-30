# Execução dos projetos cadastrados

O deploy inicial e o rollback compartilham histórico, snapshots criptografados,
labels Docker, verificação de saúde e ativação pelo proxy. O caminho antigo de
publicação direta foi desativado. O CI/CD do InfraCode continua separado.

Depois do primeiro deploy bem-sucedido, você pode ativar o
[deploy automático por webhook](webhooks.md) na mesma tela de configuração.

## Configuração na VPS

Além das credenciais MySQL existentes, configure no `.env`:

```dotenv
INFRACODE_CONFIG_KEY=SUBSTITUA_POR_UMA_CHAVE_ALEATORIA_COM_32_OU_MAIS_CARACTERES
INFRACODE_DEPLOY_USERS=seu-email-cadastrado@exemplo.com
```

Gere a chave, por exemplo, com `openssl rand -hex 32`. Guarde backup privado dela:
as versões anteriores dependem da mesma chave para restaurar suas configurações.
Nunca envie a chave para o Git. Mudar apenas o valor invalida snapshots anteriores.

Para a primeira ativação, execute no diretório do projeto:

```bash
docker compose --profile deploy up -d --build
```

Após isso o CI/CD inclui os serviços opcionais quando encontra a chave no `.env`.
A API não recebe o socket Docker. O worker tem acesso administrativo ao daemon
pelo socket: só autorize usuários e repositórios confiáveis, especialmente na VPS
compartilhada. Esta implementação não é um sandbox para executar código hostil.

## Contrato das aplicações

- Repositório GitHub público, branch configurada e Dockerfile na raiz.
- Aplicação HTTP escutando em `0.0.0.0` na porta interna configurada.
- Sem volumes persistentes, `VOLUME` na imagem, mounts ou comando sobrescrito.
- Cada aplicação recebe uma porta pública, atribuída pelo Docker no primeiro deploy.
  O painel identifica o endereço como **Nome cadastrado :porta**.
  O link usa `http://IP_DA_VPS:porta/` e preserva os caminhos originais do projeto.
- O snapshot contém as variáveis do JSON e, quando habilitado, as credenciais
  de aplicação preenchidas pelo MySQL gerenciado. A senha root não é incluída.
- O build não recebe os segredos de runtime.
- O InfraCode continua na porta 5173. Os projetos usam suas portas próprias;
  a rede/firewall da VPS precisa permitir acesso a essas portas.

## MySQL gerenciado

Na tela Deploy, marque **Provisionar MySQL privado para esta aplicação**.
O worker prepara MySQL 8, aguarda autenticação, constrói a imagem, executa o
comando de migração opcional e só publica após o healthcheck da aplicação.

Por aplicação são criados `infracode-mysql-<id>`, uma rede interna
`infracode-db-<id>` e o volume `infracode-data-<id>`. O banco não publica portas
na VPS. O container da aplicação participa da rede do banco e da rede do proxy.
As credenciais root e do usuário da aplicação são aleatórias e criptografadas no
MySQL do InfraCode. Somente as credenciais do usuário da aplicação entram no
snapshot de runtime; a senha root não é enviada à aplicação.

As variáveis automáticas padrão são `DB_HOST=mysql`, `DB_PORT=3306`, `DB_NAME`,
`DB_USER` e `DB_PASSWORD`. Não as repita em **Outras variáveis**. Para projetos
com outros nomes, preencha um objeto como:

```json
{"host":"MYSQL_HOST","port":"MYSQL_PORT","database":"MYSQL_DATABASE","user":"MYSQL_USER","password":"MYSQL_PASSWORD"}
```

O comando de migração é um array de argumentos, sem shell implícito:

```json
["./node_modules/.bin/sequelize-cli","db:migrate"]
```

Ele roda em container temporário, usando a imagem exata da versão e as mesmas
variáveis, antes de iniciar a aplicação. Não roda em rollback. Se o Dockerfile
já migra ao iniciar, deixe esse campo vazio para evitar duplicação.

### Exemplo: Itaú Node.js

- Branch `main`, porta interna `3000`, MySQL marcado e banco `itau`.
- Mapeamento vazio, pois o projeto usa os nomes padrão `DB_*`.
- Outras variáveis: `{"NODE_ENV":"production"}`.
- Migração vazia se mantiver o CMD do Dockerfile que já chama `sequelize-cli`.

O volume e as credenciais são reutilizados em novos deploys e rollbacks.
Mudar o nome do banco existente é bloqueado para evitar substituição acidental.
Falha de migração preserva os containers anteriores e o volume; alterações de
schema que já foram aplicadas não são desfeitas automaticamente.
Retenção de imagens não remove MySQL, rede ou volume do banco.
Expurgo de banco e rotação de credenciais exigem procedimento administrativo;
não são realizados automaticamente por esta versão. Preserve backups dos dados,
do banco do InfraCode e da chave de snapshots.

O CI executa `scripts/test-managed-mysql.js` somente no runner descartável:
provisiona MySQL real, executa uma migração, confere dados após reutilização e
verifica que o banco não possui porta pública. A limpeza destrutiva desse teste
é restrita aos recursos aleatórios criados pelo próprio teste.

## Concorrência e recuperação

O worker usa um lock de sessão MySQL global, com conexão exclusiva e heartbeat.
Só um processo pode executar build, recuperação, ativação e retenção de cada vez.
Isso reduz throughput, mas elimina recuperação concorrente de operações longas
e a limpeza concorrente com uma nova publicação. Perder a conexão do lock encerra
o processo; o próximo worker reconcilia o estado após a lease expirar.
O encerramento normal aguarda a operação atual antes de liberar a conexão.

O proxy lê um único JSON autoritativo trocado por rename atômico a cada aplicação.
A confirmação ocorre por HTTP no próprio proxy, não pela leitura privada de um
segundo arquivo. O modo de simulação por arquivos é exclusivo dos testes.
Não são necessários reload do Nginx nem arquivos upstream por versão no modo ativo.

Cada aplicação tem um container de proxy estável que publica uma porta livre.
Deploys e rollbacks alteram o destino desse proxy, não a porta pública.
O nome cadastrado é a identificação exibida no painel, não um hostname DNS.
O container de proxy possui labels de ownership e não é removido pela retenção
de versões. Não remova manualmente esse container, pois ele mantém o mapeamento
da porta pública. A migração adiciona `applications.publicPort`.

Imagens removidas pela retenção são marcadas no histórico e deixam de ser
elegíveis. Exclusão de aplicações com histórico é bloqueada sob o mesmo lock
da solicitação de deploy: não há exclusão automática de volumes nem perda de
auditoria. Arquivamento/expurgo administrativo não fazem parte desta versão.

## Validação

`npm test` cobre contratos da API, snapshots, execução versionada com Docker
simulado e proxy HTTP real. O CI também consulta o histórico com MySQL real e
constrói a imagem específica do worker. Builds de repositórios arbitrários e o
acesso real ao Docker na VPS dependem da configuração e autorização acima.
