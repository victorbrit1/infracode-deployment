# Operação e diagnóstico

## Contexto dos comandos

Na VPS, primeiro entre no checkout correto:

```bash
cd ~/projetos/infracode-deployment
```

Copie apenas os comandos, não o prefixo `usuario@servidor:...$` do terminal.
Os comandos abaixo atuam no Compose deste projeto. Não use limpeza global do
Docker em uma VPS compartilhada.

## Verificações iniciais

```bash
git log -1 --oneline
docker compose --profile deploy ps -a
curl -i http://localhost:5173/api/health
docker compose --profile deploy logs --tail=60 back worker app-proxy
```

Esperado: `db`, `back` e `worker` saudáveis; `front` e `app-proxy` rodando;
`migrate` encerrado com código 0. Sem o profile `deploy`, worker e proxy interno
podem não ter sido iniciados. Uma API saudável não prova que o worker está ativo.

`docker stats --no-stream` e `docker system df` ajudam a observar recursos sem
remover nada. Esses comandos podem mostrar outros projetos da VPS.

## Erros frequentes

| Mensagem/sintoma | Diagnóstico e ação |
| --- | --- |
| `no configuration file provided` | Comando fora da pasta que contém `docker-compose.yml` |
| Docker socket `permission denied` | Usuário SSH sem acesso ao Docker; solicitar permissão ao administrador |
| `Connection timed out` no SSH | Falha de rede/porta antes da autenticação; verificar acesso e firewall com o administrador |
| `Host key verification failed` | Corrigir `VPS_KNOWN_HOSTS` com a chave pública do servidor; não desabilitar verificação |
| `Permission denied (publickey)` | Verificar chave SSH do Actions e chave pública em `authorized_keys` |
| `DB_* variable is not set` | Criar/configurar `.env` na pasta do projeto |
| MySQL `using password: NO` | Processo recebeu senha vazia |
| MySQL `Access denied ... password: YES` | Credencial não corresponde ao usuário/host do banco existente |
| Chave de snapshots ausente | Configurar `INFRACODE_CONFIG_KEY` e recriar os serviços afetados |
| Usuário não autorizado | Adicionar o e-mail exato em `INFRACODE_DEPLOY_USERS` |
| Worker não ativo | Consultar `ps -a` e logs; conferir profile, chave, acesso ao socket e conectividade com MySQL |
| Outro worker já ativo | Há um executor com lock MySQL; identificar a instância legítima antes de agir |
| Deploy salvo, sem publicação | **Salvar configuração** não equivale a **Iniciar deploy** |
| Porta pública não abre externamente | Verificar primeiro o proxy local e depois firewall/regras da VPS |

Alterar `.env` não altera o ambiente de um container já criado. `restart` sozinho
não carrega novos valores. Para aplicar configurações:

```bash
docker compose --profile deploy up -d --build
```

Alterar `DB_PASSWORD` também não muda a senha dentro de um volume MySQL existente.
Preserve a credencial conhecida ou faça ajuste administrativo no banco; não apague
o volume para tentar corrigir autenticação.

## Login falha, embora as credenciais estejam corretas

Se `/api/health` retornar 502, a requisição nem está chegando à autenticação.
Consulte os logs do Nginx e do backend:

```bash
docker compose logs --tail=60 front back
```

Em versões antigas, o Nginx podia guardar o IP de um backend recriado. Uma
recuperação imediata é reiniciar somente o frontend:

```bash
docker compose restart front
curl -i http://localhost:5173/api/health
```

A configuração atual consulta o DNS interno do Docker dinamicamente. Se o 502
persistir, verifique a saúde do backend; não conclua que a senha do usuário está errada.

## Projeto publicado retorna 502 após reinício

Compare o `host` do arquivo `/runtime/proxy/app-<id truncado>.json` com as redes
do container ativo. Versões antigas gravavam o IP interno, que pode mudar após
reiniciar containers/Docker. O proxy continuava tentando o endereço anterior.

Os destinos novos usam o nome do container na rede Docker de publicação. Esse
nome resolve o endereço atual. O worker também verifica rotas antigas na partida
e, quando estiver livre, em intervalos de aproximadamente um minuto. Só altera
rotas da versão ativa bem-sucedida cujo container está rodando e possui as labels
corretas da aplicação e do deploy. Não altera rotas de operações em andamento.
A porta pública, o snapshot, o MySQL e a versão ativa são preservados; os proxies
existentes leem o JSON atualizado, sem precisar ser removidos ou recriados.

Após aplicar a correção pelo CI/CD, confira o log do worker:

```bash
docker compose logs --tail=80 worker
```

`Rotas antigas atualizadas para DNS Docker` informa quantas rotas foram corrigidas.
Se a aplicação ou o banco estiverem parados, ou a rota divergir da versão ativa,
investigue esses recursos; a atualização de endereço não substitui a recuperação
de operações ou a correção de erros da própria aplicação.

Referência: [resolução de nomes em redes bridge do Docker](https://docs.docker.com/engine/network/drivers/bridge/#differences-between-user-defined-bridges-and-the-default-bridge).

## Interface parece antiga

Confirme no Actions se o job **deploy**, não apenas os testes, concluiu para o
commit esperado. A VPS deve estar no mesmo commit. Use Ctrl+Shift+R para recarregar
o navegador. Os arquivos do frontend recebem `Cache-Control: no-store` na
configuração atual do Nginx.

Um CI verde pode atualizar o workspace sem habilitar o executor se não houver
chave de snapshots configurada. O script registra aviso, e a tela Deploy consulta
`/api/deploy-readiness` para informar o motivo de indisponibilidade.

## Projeto falhou ao publicar

Leia o status e os logs no Histórico antes de repetir a solicitação. Confira:

1. Repositório público, branch correta e Dockerfile na raiz.
2. Build sem dependência dos segredos de runtime.
3. Aplicação escutando em `0.0.0.0`, na porta interna cadastrada.
4. Healthcheck HTTP respondendo no caminho esperado.
5. Ambiente JSON válido e sem sobrescrever variáveis MySQL geradas.
6. Nome do banco igual ao escolhido na primeira publicação.
7. Migração executável presente na imagem e comando fornecido como array JSON.

O Compose do repositório não é executado: o suporte MySQL é provisionado pelo
InfraCode. Outros serviços exigidos pelo projeto não surgem automaticamente.

Se o estado estiver aguardando reconciliação, não remova manualmente containers
ou altere referências no banco para "destravar". Verifique a causa e deixe o
worker recuperar a operação quando Docker, MySQL e proxy estiverem disponíveis.

## Dados, retenção e backup

Volumes persistentes não substituem backup. Um plano de recuperação precisa
preservar o MySQL da plataforma, a chave de snapshots e os dados de cada MySQL
gerenciado. Guarde cópias fora da VPS e teste a restauração em ambiente isolado.
Restauração exige compatibilizar o schema com a versão da aplicação escolhida.

Não troque a chave `INFRACODE_CONFIG_KEY` sem um procedimento de migração dos
snapshots. Não remova o proxy estável, pois sua porta pública depende desse
container. Não execute `down --volumes` na VPS como rotina de atualização.
No CI, a limpeza de volumes ocorre apenas no runner descartável.

Expurgo de aplicações com histórico, rotação de credenciais e recuperação de
dados não são ações automáticas do painel nesta versão.

## Evidências para diagnóstico

Ao relatar um erro, informe commit, horário, etapa e código HTTP/status da operação.
Envie apenas trechos relevantes dos logs. Não envie `.env`, chave SSH privada,
cookies de sessão ou saída completa de `docker inspect`, que pode conter segredos.
