# Deploy automático dos projetos GitHub

Esta integração atualiza as aplicações cadastradas no InfraCode. O workflow
GitHub Actions do próprio InfraCode continua responsável por atualizar a plataforma.

## Ativar por aplicação

1. Atualize o InfraCode na VPS pelo CI/CD, incluindo migrações, API, frontend e
   worker. O worker precisa estar ativo no profile `deploy`.
2. Conclua um deploy manual da aplicação, com branch, porta interna, variáveis e
   MySQL configurados corretamente.
3. Abra **Deploy → Deploy automático**, marque **Ativar deploy automático pelo
   GitHub** e clique em **Salvar deploy automático**.
4. Copie a **Payload URL** e o **Secret** gerados. O segredo aparece somente ao
   ser criado ou substituído. Ele é específico daquela aplicação.
5. No repositório GitHub, abra **Settings → Webhooks → Add webhook**. Você precisa
   ser proprietário ou ter acesso administrativo ao repositório.
6. Preencha a Payload URL copiada, escolha **Content type: application/json**, cole
   o Secret e selecione **Just the push event**. Mantenha **Active** marcado.
7. Salve. O evento `ping` deve receber HTTP `200` em **Recent Deliveries**.
8. Faça um push na branch configurada. O evento `push` recebe `202` e o deploy
   aparece no Histórico após ser encaminhado ao worker.

Na VPS atual a URL tem este formato (use o UUID real exibido no painel):

```text
http://179.199.136.123:5173/api/webhooks/github/UUID_DA_APLICACAO
```

Abra o InfraCode pelo endereço público para copiar a URL correta. `localhost`
não serve como destino para entregas do GitHub. A integração reutiliza a porta
5173 do InfraCode; a porta pública do projeto e a 3030 do Grafana são independentes.
Para proteger o tráfego em trânsito, configure HTTPS na infraestrutura; a
assinatura HMAC verifica autenticidade/integridade e não criptografa o payload.

Não precisa adicionar PAT, chave SSH do GitHub ou segredo novo no `.env`.
O segredo do webhook é gerado pelo servidor e guardado criptografado com a
`INFRACODE_CONFIG_KEY` existente. Preserve essa chave. O proprietário deve
permanecer autorizado em `INFRACODE_DEPLOY_USERS`.
O Compose entrega essa lista tanto à API quanto ao worker; ambos verificam a
autorização. Alterar `.env` exige reaplicar os dois containers, não apenas reiniciá-los.

## Como as versões são publicadas

- Somente `push` de `refs/heads/<branch configurada>` do repositório cadastrado é
  aceito. Tags, outras branches e exclusões de branch são ignoradas.
- A assinatura `X-Hub-Signature-256` é verificada sobre os bytes originais antes
  de interpretar o JSON. Payloads têm limite de 2 MiB.
- O identificador `X-GitHub-Delivery` é persistido com restrição única por
  aplicação. Reentregar o mesmo evento retorna `200`, sem duplicar o deploy.
- Pushes ficam no MySQL como `pending`, sobrevivendo a reinícios do worker.
  Havendo operação ativa, aguardam. Ao liberar a aplicação, o worker cria uma
  operação de deploy e marca a entrega como `queued` na mesma transação.
- O worker processa a ordem de recebimento persistida. O GitHub pode entregar
  eventos fora da ordem dos pushes; a fila não consulta nem reordena o histórico
  remoto. Evite reentregar pushes antigos para não publicar um commit anterior.
- O build faz checkout do SHA completo `after` do evento. Se não puder buscar
  esse commit, falha preservando a versão anterior; não substitui pelo HEAD atual.
- Variáveis, credenciais do MySQL e comando de migração vêm do snapshot e do
  runtime da versão ativa bem-sucedida quando o worker prepara a operação. A porta
  interna vem da configuração atual da aplicação.
- Para mudar variáveis ou MySQL, faça um novo deploy manual com a configuração
  desejada. Salvar apenas branch/porta não salva o JSON de variáveis.
- Depois de trocar repositório ou branch, salve novamente o deploy automático.
  Para outro repositório, conclua antes seu primeiro deploy manual.
- Builds, migrações, healthcheck, troca do proxy, histórico, retenção e rollback
  usam o mesmo executor dos deploys manuais. Migrações não são desfeitas.
- Um `202` confirma recebimento durável, não publicação concluída. Falhas de build
  ou healthcheck são vistas no Histórico; não disparam tentativa automática infinita.

## Desativar ou substituir o segredo

Desmarque a opção e salve para interromper a aceitação e descartar entregas
`pending`. Operações já enviadas ao executor continuam; desativação não é cancelamento
de deploy. Remover autorização do proprietário também bloqueia novos deploys.

Se perdeu o Secret, clique em **Gerar novo segredo** e atualize o campo no GitHub.
O anterior deixa de funcionar e entregas pendentes são descartadas. Não troque
a chave global de snapshots para substituir um segredo de webhook.

## API e diagnóstico

Rotas com sessão e ownership:

- `GET /api/applications/:id/webhook`: opção, caminho, branch e última entrega;
  não retorna o segredo armazenado.
- `PUT /api/applications/:id/webhook`: `{ "enabled": true }`; adicione
  `"rotateSecret": true` para substituir o segredo. Ativação/rotação exigem
  autorização de deploy. A resposta traz `secret` apenas quando gerado.

Recepção sem sessão, autenticada por assinatura:

- `POST /api/webhooks/github/:id`: `Content-Type: application/json`,
  `X-GitHub-Event`, `X-GitHub-Delivery` e `X-Hub-Signature-256`.
- `200`: ping, evento ignorado ou entrega repetida; `202`: push persistido;
  `401`: assinatura inválida; `403`: repositório/proprietário não autorizado;
  `404`: aplicação/webhook inexistente; `413`: payload grande demais;
  `415`: Content-Type não suportado; `503`: configuração criptografada indisponível.

Consulte **Recent Deliveries** no GitHub, a última entrega na configuração de
Deploy e o Histórico do InfraCode. Uma entrega `pending` demora enquanto outro
deploy/rollback executa ou o worker está parado. `queued` indica operação criada;
o resultado final está no Histórico. Para investigar o worker:

```bash
cd ~/projetos/infracode-deployment
docker compose --profile deploy ps -a
docker compose logs --tail=80 back worker
```

`npm test` cobre assinatura, autorização, idempotência concorrente, fila, rotação,
snapshot/MySQL e checkout com Git real. O CI também executa
`src/api/tests/integration/github-webhook.js` dentro do container, com MySQL real
descartável, para validar migração e enfileiramento transacional.

Referências: [criação de webhooks](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks),
[validação de assinaturas](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
e [payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads#push).
