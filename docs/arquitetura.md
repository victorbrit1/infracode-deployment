# Arquitetura

## Dois processos de deploy

O **CI/CD da plataforma** atualiza o checkout do InfraCode na VPS após testes.
O **deploy de um projeto cadastrado** é solicitado pela API e processado pelo
worker. Eles usam fluxos, imagens e registros distintos.

```mermaid
flowchart LR
  Browser[Navegador] --> Front[Nginx :5173]
  Front --> API[API Express]
  API --> PlatformDB[(MySQL do InfraCode)]
  Worker[Worker exclusivo] --> PlatformDB
  Worker --> Git[GitHub público]
  Worker --> Docker[Docker Engine e Buildx]
  Worker --> Routes[Rotas compartilhadas]
  Public[IP:porta da aplicação] --> Proxy[Proxy exclusivo da aplicação]
  Proxy --> Routes
  Proxy --> Version[Container da versão ativa]
  Version --> AppDB[(MySQL privado opcional)]
```

## Serviços do Compose

| Serviço | Responsabilidade | Exposição |
| --- | --- | --- |
| `db` | Contas, sessões, aplicações e histórico | Rede interna |
| `migrate` | Migrações Sequelize da plataforma | Job com término esperado |
| `back` | Autenticação e operações da API | Rede interna, porta 3000 |
| `front` | Interface e encaminhamento `/api/` | Porta 5173 |
| `app-proxy` | Consulta HTTP das rotas ativas | Profile `deploy`, rede interna |
| `worker` | Build, publicação, rollback e recuperação | Profile `deploy`, socket Docker |
| `metrics-exporter` | Coleta de recursos por labels Docker | Profile `monitoring`, rede interna |
| `prometheus` | Histórico e regras de métricas | Profile `monitoring`, rede interna |
| `grafana` | Dashboard de CPU, memória, rede e I/O | Profile `monitoring`, loopback :3030 por padrão |

O target `runtime` do Dockerfile executa a API. O target `worker` instala Git e
Docker CLI/Buildx. O target final preserva a API como resultado de `docker build .`.

## Recursos por aplicação

| Recurso | Nome/identificação |
| --- | --- |
| Proxy estável | `infracode-proxy-<applicationId>` |
| Versão da aplicação | Nome contendo applicationId e deploymentId |
| Builder temporário | `infracode-build-<deploymentId>` |
| MySQL | `infracode-mysql-<applicationId>` |
| Rede privada do banco | `infracode-db-<applicationId>` |
| Volume de dados | `infracode-data-<applicationId>` |
| Job de migração | `infracode-migrate-<deploymentId>` |

Labels identificam ownership e função. A limpeza de versões não apaga MySQL,
volume ou proxy estável. A porta pública é atribuída pelo Docker ao proxy na
primeira publicação e registrada em `applications.publicPort`.

O destino do proxy usa o nome do container na rede de publicação, resolvido pelo
DNS do Docker. Reinícios podem mudar IPs internos; esses IPs não são persistidos
nos novos destinos. O worker converte rotas antigas da versão ativa para nomes
estáveis sob seu lock global, sem interferir em operações em andamento.

## Persistência e segredos

- `applications`: cadastro, configurações e referências à operação/versão ativa.
- `deployments`: solicitação, commit, imagem, container, status, logs e resultado.
- `deployment_configs`: snapshots de ambiente criptografados.
- `managed_databases`: credenciais criptografadas e identidade do MySQL por aplicação.
- `application_webhooks`: opção por aplicação, branch/repositório e segredo criptografado.
- `webhook_deliveries`: inbox persistente, commit, identificador único e operação de destino.
- Volumes Docker: dados MySQL, rotas compartilhadas e área de trabalho do worker.

Tags identificam o build, mas a execução/restauração usa ID ou digest da imagem.
O banco da plataforma, a chave `INFRACODE_CONFIG_KEY` e os volumes dos projetos
precisam ser preservados em conjunto para recuperação operacional.

## Ordem de execução

1. A API autentica o proprietário e valida a autorização de publicação.
2. Sob transação e lock da aplicação, cria a operação e o snapshot.
3. O worker exclusivo assume a fila. Um lock de sessão MySQL global impede
   duas instâncias de executar ou recuperar operações simultaneamente.
4. Para MySQL gerenciado, provisiona recursos ou verifica os existentes.
5. Para deploy, clona a branch e constrói a imagem. Em webhook, faz checkout do
   SHA exato recebido; no manual, registra o HEAD encontrado.
6. Executa a migração opcional antes do container da aplicação.
7. Inicia e verifica a versão candidata.
8. Troca o JSON autoritativo da rota e confirma o destino pelo proxy HTTP.
9. Registra sucesso, ajusta restart policy e aplica retenção.

O rollback reutiliza imagem e snapshot existentes; não constrói código e não
executa o comando separado de migração. Um CMD do próprio projeto que migra ao
iniciar continuará sendo executado pelo Docker, inclusive em rollback.

No deploy automático, a API valida a assinatura GitHub antes de interpretar o
payload e persiste a entrega. O worker transforma entregas pendentes em operações
sob o mesmo lock por aplicação, reutilizando o snapshot ativo. A operação e o
vínculo da entrega são gravados na mesma transação. Veja [Webhooks](webhooks.md).

## Falhas e consistência

Status: `queued`, `running`, `verifying`, `switching`, `succeeded`, `failed` e
`canceled`. Nem todo estado possui uma ação pública correspondente na interface.

Falhas antes da ativação preservam a versão anterior. Se a troca do proxy ocorrer
mas a confirmação no banco falhar, o worker verifica o estado persistido antes
de restaurar o destino. Em caso de dúvida, mantém os containers e a operação
bloqueada para reconciliação. Uma migração cujo encerramento é incerto também
mantém o bloqueio até recuperação segura.

Isso não representa garantia de zero interrupção: conexões em andamento,
reinícios da infraestrutura e migrações incompatíveis podem afetar atendimento.
