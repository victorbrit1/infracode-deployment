# Deploy automático do InfraCode

Push na branch `main` executa testes, sobe a stack em um runner temporário para
validar build e migrações e, se tudo passar, atualiza o InfraCode por SSH.
Pull requests para `main` executam somente os testes. O `.env` permanece na VPS.
Este fluxo publica o próprio InfraCode; o deploy dos projetos cadastrados é uma funcionalidade separada.

## 1. Criar uma chave exclusiva para o Actions

Na VPS, conectado como `victor`:

```bash
mkdir -p ~/.ssh
chmod 700 ~/.ssh
ssh-keygen -t ed25519 -C "github-actions-infracode" -f ~/.ssh/infracode_actions -N ""
cat ~/.ssh/infracode_actions.pub >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
```

Não sobrescreva uma chave existente: se `infracode_actions` já existir, reutilize-a.
Essa chave permite que o Actions acesse a VPS como `victor`, que já tem acesso ao Docker.

## 2. Cadastrar os secrets no GitHub

No repositório: **Settings → Secrets and variables → Actions → New repository secret**.

| Secret | Valor |
| --- | --- |
| `VPS_HOST` | IP ou hostname da VPS, sem `http://` |
| `VPS_USER` | `victor` |
| `VPS_SSH_KEY` | Conteúdo completo de `~/.ssh/infracode_actions`, incluindo BEGIN e END |
| `VPS_KNOWN_HOSTS` | Linha com IP/hostname e chave pública do servidor, conforme abaixo |

Para copiar a chave privada diretamente para o secret (não envie no chat nem faça commit):

```bash
cat ~/.ssh/infracode_actions
```

Para obter a linha de identificação do servidor pela sessão SSH já confiável,
substitua `IP_DA_VPS` pelo mesmo valor de `VPS_HOST`:

```bash
printf 'IP_DA_VPS '
cat /etc/ssh/ssh_host_ed25519_key.pub
```

Copie a linha resultante inteira para `VPS_KNOWN_HOSTS`.
O workflow usa SSH na porta 22 e verifica essa chave do servidor.

O caminho padrão é `/home/victor/projetos/infracode-deployment`.
Se necessário, crie a **variable** `VPS_PATH` com o caminho absoluto correto.

## 3. Conferir o checkout existente

Na VPS:

```bash
cd ~/projetos/infracode-deployment
git branch --show-current
git status --short
test -f .env && echo '.env presente'
docker ps
git ls-remote origin refs/heads/main
```

A branch deve ser `main`, o checkout deve estar sem alterações locais e o `.env`
deve conter as credenciais já configuradas no MySQL. Não altere a senha root de
um banco existente apenas para ativar o workflow.

Se o repositório for privado, o usuário da VPS também precisa ter acesso de
leitura ao GitHub, por exemplo por uma deploy key separada. A chave usada pelo
Actions para entrar na VPS não concede automaticamente acesso ao repositório.

## 4. Ativar

Envie os arquivos do workflow, script e testes para `main`. Acompanhe a execução
na aba **Actions**. Depois disso, cada novo push para `main` executa o fluxo.
Também é possível usar **Run workflow**, selecionando `main`, após o workflow
estar disponível na branch padrão do repositório.

O deploy preserva o volume MySQL, usa o projeto Compose `infracode-deployment`
e não para serviços de outros projetos. Não executa `down`, `prune` ou limpeza
de volumes na VPS. A etapa `down --volumes` existe somente no runner descartável de CI.

Os builds são feitos na VPS; podem consumir CPU e memória e a atualização pode
ter uma breve indisponibilidade. Uma falha é exibida no Actions; não há rollback
automático de código nem de migrações nesta versão.
