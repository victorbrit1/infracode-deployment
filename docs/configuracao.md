# Configuração

## Onde configurar cada informação

| Local | Conteúdo |
| --- | --- |
| `.env` na pasta do InfraCode | MySQL da plataforma, chave de snapshots e autorização |
| Secrets do GitHub | Conexão SSH do CI/CD com a VPS |
| Tela Deploy | Branch, porta interna, ambiente do projeto e opções MySQL |
| Snapshot criptografado | Ambiente imutável de uma versão publicada |

O Compose lê o `.env` no diretório do projeto. Ele não é incluído na imagem e
não deve ser commitado. Arquivos `.env` de repositórios clonados também não
substituem a configuração informada pelo painel.

## Variáveis da plataforma

| Variável | Uso |
| --- | --- |
| `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Credenciais da plataforma; exigidas pelo Compose |
| `DB_ROOT_PASSWORD` | Inicialização do MySQL da plataforma; deve corresponder ao volume existente |
| `DB_HOST`, `DB_PORT` | Execução nativa; no Compose são sobrescritos por `db:3306` |
| `INFRACODE_CONFIG_KEY` | Chave estável, pelo menos 32 caracteres para operação do worker |
| `INFRACODE_DEPLOY_USERS` | E-mails de login autorizados, separados por vírgula |
| `HOST`, `PORT` | Bind da API; Compose usa `0.0.0.0:3000` |
| `FRONTEND_ORIGIN` | Origem permitida pela configuração de CORS da API |

O `.env.example` possui valores demonstrativos. Defina as credenciais antes de
inicializar um ambiente novo. Mudar as variáveis não altera automaticamente as
senhas que já existem no volume MySQL.

## Worker e redes

O Compose configura `INFRACODE_DOCKER_NETWORK`, `INFRACODE_PROXY_CONFIG_DIR`,
`INFRACODE_PROXY_CONTROL_URL` e `INFRACODE_PROXY_VOLUME`. Não os altere sem
manter consistência com nomes de redes, volumes e serviços.

O código do worker também aceita opções como `INFRACODE_RETAIN_VERSIONS`,
`INFRACODE_WORKER_LEASE_MS` e `DOCKER_BIN`. Declarar uma variável no `.env`
não a injeta automaticamente em todo serviço: para sobrescrever esses defaults
no Compose, inclua a variável em `worker.environment`.

O modo de proxy ativo usa confirmação HTTP. `INFRACODE_PROXY_RELOAD_CMD` é uma
opção legada; não substitui o serviço ativo configurado pelo Compose.

## Ambiente do projeto

Use um objeto JSON, com nomes de variáveis válidos e valores sem quebras de linha:

```json
{"NODE_ENV":"production","LOG_LEVEL":"info"}
```

Variáveis são entregues em runtime, não como argumentos de build. Não coloque
senhas no Dockerfile. Com MySQL gerenciado, não repita no JSON os nomes definidos
no mapeamento: a API os preenche com as credenciais exclusivas da aplicação.

O nome do banco pode ser escolhido na primeira publicação. Depois fica fixo.
O mapeamento pode adaptar `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` e
`DB_PASSWORD` a outros nomes de configuração, sem editar o código do projeto.

## Porta interna e porta pública

A porta interna é aquela em que o processo do projeto escuta no container.
A pública pertence ao proxy estável e não precisa ser igual à interna.
O nome aparece no painel como `Nome da aplicação :porta`; não é um nome DNS.
Sem configuração adicional, os endpoints públicos usam HTTP, não HTTPS.
