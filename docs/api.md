# Referência da API

Base pública do InfraCode: `http://HOST:5173/api`.
Os exemplos usam placeholders; não publique cookies, senhas ou chaves reais.

## Autenticação

| Método | Rota | Função |
| --- | --- | --- |
| POST | `/auth/register` | Criar conta e sessão |
| POST | `/auth/login` | Iniciar sessão |
| GET | `/auth/me` ou `/auth/session` | Consultar a sessão |
| POST | `/auth/logout` | Revogar a sessão atual |
| GET | `/auth/history` | Consultar histórico de autenticação |

Cadastro:

```json
{"name":"Seu nome","email":"voce@exemplo.com","password":"SUA_SENHA"}
```

Login:

```json
{"email":"voce@exemplo.com","password":"SUA_SENHA","remember":true}
```

A sessão usa cookie HTTP. O frontend envia credenciais same-origin. Em clientes
de teste, preserve o `Set-Cookie` recebido e envie o cookie nas próximas chamadas.
Cadastrar uma conta não concede automaticamente autorização de deploy: o e-mail
também deve estar em `INFRACODE_DEPLOY_USERS`.

## Saúde e disponibilidade

| Método | Rota | Autenticação |
| --- | --- | --- |
| GET | `/health` | Não; verifica conexão com MySQL da plataforma |
| GET | `/deploy-readiness` | Sim; verifica chave, usuário autorizado e lock do worker |

Exemplo de resposta de disponibilidade:

```json
{"ready":false,"reasons":["Worker de deploy não está ativo."],"workerActive":false}
```

`ready: true` não garante sucesso de um projeto: build, MySQL privado, migração
e healthcheck são verificados durante a execução.

## Aplicações

Todas as rotas abaixo exigem sessão e restringem acesso ao proprietário.

| Método | Rota | Resultado |
| --- | --- | --- |
| POST | `/applications` | Cadastrar aplicação |
| GET | `/applications` | Listar aplicações do usuário |
| GET | `/applications/:id` | Consultar aplicação e configurações salvas |
| PUT | `/applications/:id` | Atualizar nome, descrição e repositório |
| PUT | `/applications/:id/deploy-config` | Salvar branch e porta interna |
| DELETE | `/applications/:id` | Excluir somente aplicação sem histórico/recursos gerenciados |

Cadastro/edição:

```json
{"name":"Minha API","description":"API HTTP","repositoryUrl":"https://github.com/usuario/projeto"}
```

Configuração de deploy:

```json
{"branch":"main","port":3000}
```

Salvar a configuração não cria um deploy. A porta pública é atribuída na
publicação e aparece como `publicPort`. MySQL gerenciado é escolhido na
solicitação de deploy; a API guarda a preferência para reapresentá-la no painel.

## Iniciar deploy

`POST /applications/:id/deployments`

Headers:

```text
Content-Type: application/json
Idempotency-Key: deploy-identificador-unico-001
```

Projeto sem banco gerenciado:

```json
{"env":{"NODE_ENV":"production"}}
```

Projeto com MySQL:

```json
{
  "env":{"NODE_ENV":"production"},
  "mysql":{
    "database":"itau",
    "mapping":{
      "host":"DB_HOST",
      "port":"DB_PORT",
      "database":"DB_NAME",
      "user":"DB_USER",
      "password":"DB_PASSWORD"
    },
    "migrationCommand":["./node_modules/.bin/sequelize-cli","db:migrate"]
  }
}
```

O mapeamento pode ser omitido para usar os nomes padrão. Use `migrationCommand: []`
se não houver migração separada ou se o CMD da imagem já a executar.
Não envie as variáveis MySQL geradas também em `env`.

Resposta inicial: `202`, com `id` da operação. Uma repetição com a mesma chave
na mesma aplicação retorna a operação existente; use uma nova chave para uma
nova solicitação. A resposta não significa publicação concluída.

## Webhook GitHub por aplicação

`GET /applications/:id/webhook` consulta a configuração; `PUT` na mesma rota
recebe `{ "enabled": true }` e, opcionalmente, `"rotateSecret": true`.
Exige sessão e ownership; ativação/rotação exigem autorização de deploy.
O segredo só é retornado ao ser gerado. A ativação exige um deploy bem-sucedido.

`POST /api/webhooks/github/:id` recebe eventos GitHub sem sessão, com assinatura
HMAC-SHA256 obrigatória, corpo JSON original (até 2 MiB) e identificador de entrega.
Responde `202` após persistir o push; o worker cria o deploy quando a aplicação
estiver livre. Receber `202` não significa sucesso da publicação.
Reentregas do mesmo identificador são deduplicadas. Consulte [Webhooks](webhooks.md).

## Histórico e acompanhamento

- `GET /applications/:id/deployments`: versão ativa, operação em andamento,
  histórico e elegibilidade para rollback.
- `GET /applications/:id/deployments/:deploymentId`: status e logs de uma operação.

Estados possíveis:

```text
queued → running → verifying → switching → succeeded
                   ↘ failed
```

O model também prevê `canceled`, mas não há endpoint público de cancelamento.
Uma operação `switching` pode aguardar reconciliação, sem significar sucesso ou
falha definitiva. O cliente deve consultar o histórico para acompanhar a evolução.

## Solicitar rollback

`POST /applications/:id/rollbacks`, com `Content-Type: application/json` e,
preferencialmente, `Idempotency-Key` estável para repetir a mesma solicitação.

```json
{
  "targetDeploymentId":"UUID_DA_VERSAO_ANTERIOR",
  "confirmed":true,
  "databaseWarningAcknowledged":true
}
```

Para uma incompatibilidade de schema reconhecida, a API também exige
`databaseRecoveryAcknowledged: true` e `recoveryProcedure` com descrição de
pelo menos 10 caracteres. Essa descrição não executa recuperação de banco.

O rollback gera uma nova operação, referencia a origem e preserva o histórico.
Não reexecuta o comando separado de migração e não reverte dados.

## Erros relevantes

| HTTP | Situação típica |
| --- | --- |
| 400 | JSON/configuração inválida, confirmação ausente ou snapshot indisponível |
| 401 | Sessão ausente, inválida ou expirada |
| 403 | Usuário não autorizado a publicar código |
| 404 | Recurso inexistente ou pertencente a outro usuário |
| 409 | Operação simultânea, versão já ativa, nome de banco alterado ou exclusão bloqueada |
| 422 | Referência imutável de imagem indisponível em uma solicitação de rollback |
| 500 | Falha interna; consultar logs do backend |
| 502 | Proxy não alcançou o backend; não equivale a credenciais incorretas |

Erros de validação podem retornar `errors` por campo; outros retornam `error`
e, em algumas rotas, `code`. A API não possui formato único de erro para todas
as rotas. Não use somente o texto da mensagem como contrato do cliente.
