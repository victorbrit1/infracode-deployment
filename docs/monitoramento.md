# Monitoramento com Grafana e Prometheus

## O que é coletado

O profile opcional `monitoring` adiciona Grafana, Prometheus e um coletor Docker
do InfraCode. O dashboard **InfraCode — Recursos dos containers** vem provisionado
na pasta **InfraCode**, com datasource pronto e filtro por `application_id`.
`platform` identifica os serviços do próprio workspace; projetos usam seu UUID.
O UUID pode ser consultado na URL da tela Deploy/Histórico.

Os 12 painéis mostram containers rodando/parados, disponibilidade e idade da
coleta, CPU, memória usada/limite, processos, rede recebida/enviada e I/O de disco.

- CPU de 100% representa um núcleo; um container pode ultrapassar 100%.
- Memória desconta cache inativo quando o Docker o informa. Um serviço sem limite
  explícito pode reportar a RAM do host como limite, não uma reserva exclusiva.
- Disco significa bytes lidos/escritos, não espaço livre ou tamanho dos volumes.
- Jobs de migração encerrados normalmente aparecem como parados; isso não é falha.
- A primeira amostra de CPU/rede pode não permitir calcular uma taxa.
- Não são coletadas consultas SQL, senhas, variáveis de ambiente ou logs de aplicação.

O coletor consulta apenas containers com `infracode.managed=true` ou serviços
com `infracode.monitor=true` do projeto Compose configurado. Os containers do
professor/outros alunos sem essas labels não entram nos gráficos. Builders ou
outros recursos sem labels de monitoramento também não aparecem.
Não é um monitoramento completo do hardware ou filesystem de toda a VPS.

## Ativar

Depois de atualizar o checkout, configure no `.env` da pasta do projeto:

```dotenv
INFRACODE_MONITORING_ENABLED=true
GRAFANA_ADMIN_USER=admin
GRAFANA_ADMIN_PASSWORD=SUBSTITUA_POR_UMA_SENHA_FORTE_DE_PELO_MENOS_12_CARACTERES
GRAFANA_PORT=3030
GRAFANA_BIND_ADDRESS=127.0.0.1
```

Gere a senha, por exemplo, com `openssl rand -hex 24`. Ela é independente da
senha do workspace e da chave de snapshots. Não use o placeholder acima como senha.

```bash
docker compose --profile monitoring up -d --build --wait metrics-exporter prometheus grafana
docker compose --profile monitoring ps -a
```

Para a instalação completa, os profiles podem ser combinados:

```bash
docker compose --profile deploy --profile monitoring up -d --build
```

O CI/CD reaplica os serviços de monitoramento quando encontra
`INFRACODE_MONITORING_ENABLED=true` no `.env` da VPS. Os serviços do workspace
recebem labels ao serem recriados; containers antigos sem essas labels podem
não aparecer até sua próxima atualização.

## Acessar

Por padrão, o Grafana fica somente no loopback da VPS, na porta 3030, preservando
as portas 3005/9090/9100 que já estavam em uso por outros projetos.
No terminal do seu computador, mantenha aberto:

```bash
ssh -N -L 3030:127.0.0.1:3030 victor@IP_DA_VPS
```

Abra `http://localhost:3030`, faça login com as credenciais do `.env` e acesse
**Dashboards → InfraCode → InfraCode — Recursos dos containers**.
Se a porta local 3030 estiver ocupada, use `-L 3031:127.0.0.1:3030` e abra 3031.

Para publicar diretamente `http://IP_DA_VPS:3030`, configure conscientemente
`GRAFANA_BIND_ADDRESS=0.0.0.0` e recrie o serviço. Isso exige que a porta esteja
disponível e liberada na infraestrutura. O acesso é HTTP; para exposição contínua,
configure HTTPS em um proxy externo. O túnel SSH evita abrir uma porta pública.

Prometheus e o coletor não têm portas publicadas no host. Nenhum Grafana,
Prometheus ou node-exporter preexistente na VPS é reconfigurado.

## Persistência, consumo e acesso ao Docker

- `grafana_data` mantém usuários/configurações do Grafana.
- `prometheus_data` mantém séries históricas. Retenção: 7 dias ou 512 MB de blocos,
  o que limitar primeiro. WAL e dados em memória podem consumir espaço adicional.
- Limites dos serviços: coletor 128 MB/0,2 CPU, Prometheus 256 MB/0,5 CPU e Grafana
  256 MB/0,5 CPU. Uso real depende da quantidade de containers e consultas.
- Coleta a cada aproximadamente 15 segundos; o intervalo aumenta se Docker estiver lento.
- O coletor tem acesso ao socket Docker. O código usa somente GET, mas um mount
  `:ro` não restringe o protocolo do socket. Trate esse serviço como privilegiado
  e não publique sua porta nem execute código não confiável nele.

As credenciais `GF_SECURITY_ADMIN_*` inicializam o banco do Grafana. Alterar
somente `.env` depois da primeira inicialização não troca a senha do usuário
existente; use o procedimento administrativo do próprio Grafana. Não remova o
volume para tentar corrigir uma senha.

## Alertas e diagnóstico

Prometheus carrega regras para coleta indisponível por 2 minutos e memória acima
de 90% do limite reportado por 10 minutos. As regras podem ser consultadas na
fonte Prometheus pelo Grafana (métrica `ALERTS`). Não há envio de e-mail/Slack
configurado: isso exige integrar Alertmanager ou contatos de alertas do Grafana.

```bash
docker compose --profile monitoring logs --tail=60 metrics-exporter prometheus grafana
docker compose --profile monitoring exec metrics-exporter node -e "fetch('http://127.0.0.1:9400/metrics').then(r=>r.text()).then(console.log)"
```

Se `infracode_exporter_collection_success` for zero, verifique socket e logs.
Se a idade da coleta aumentar, verifique latência do Docker/quantidade de containers.
Se aparecer **No data**, confira o datasource, filtro da aplicação e espere duas
coletas. Métricas de taxa também precisam de mais de uma amostra.

Os dashboards são provisionados por arquivo: altere o JSON versionado para
mudanças permanentes. Não remova os volumes como rotina de atualização.

## Testes e referências

`npm test` valida cálculos, escape de labels, deduplicação, isolamento da coleta
e erros sem expor conteúdo do daemon. O CI usa `promtool`, inicia a stack e
verifica dashboard, datasource e métricas reais via `scripts/test-monitoring.js`.
Esse teste é exclusivo do runner descartável. Aprovação dos testes locais não
substitui uma primeira validação dos containers reais na VPS.

- [Provisionamento do Grafana](https://grafana.com/docs/grafana/latest/administration/provisioning/).
- [Imagem Docker do Grafana](https://grafana.com/docs/grafana/latest/setup-grafana/installation/docker/).
- [Instalação e persistência do Prometheus](https://prometheus.io/docs/prometheus/latest/installation/).
- [API Docker Engine](https://docs.docker.com/reference/api/engine/version/v1.44/).
