#!/usr/bin/env bash
set -euo pipefail

project_path=${1:?Informe o diretório do projeto}
commit=${2:?Informe o commit testado}
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo 'Commit inválido.' >&2; exit 1; }
cd "$project_path"

# Mesmo nome usado no primeiro deploy: mantém a rede e o volume existentes.
compose=(docker compose -p infracode-deployment)
exec 9>.git/infracode-deploy.lock
flock -w 600 9

[[ -f .env ]] || { echo 'Crie o .env na VPS antes do primeiro deploy.' >&2; exit 1; }
[[ "$(git branch --show-current)" == main ]] || { echo 'O checkout da VPS deve estar na branch main.' >&2; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo 'Existem alterações locais na VPS. Resolva-as antes do deploy.' >&2; exit 1; }
docker info >/dev/null

git fetch origin main
git merge-base --is-ancestor "$commit" origin/main
git merge --ff-only "$commit"
[[ "$(git rev-parse HEAD)" == "$commit" ]] || { echo 'A VPS já está em outro commit; deploy antigo ignorado.' >&2; exit 1; }

"${compose[@]}" config --quiet
if ! "${compose[@]}" up -d --build --wait --wait-timeout 180 db migrate back; then
  "${compose[@]}" ps -a
  "${compose[@]}" logs --tail=60 migrate
  exit 1
fi

# Recria o Nginx para resolver o endereço atual do container back.
"${compose[@]}" up -d --no-deps --force-recreate front
if grep -Eq '^INFRACODE_CONFIG_KEY=.{32,}$' .env; then
  "${compose[@]}" --profile deploy up -d --build --wait --wait-timeout 900 app-proxy worker
else
  printf '\nAVISO: site atualizado, mas publicação de projetos está desativada. Configure INFRACODE_CONFIG_KEY e INFRACODE_DEPLOY_USERS na VPS.\n'
fi
curl --fail --silent --show-error --max-time 10 \
  --retry 10 --retry-delay 2 --retry-all-errors --retry-max-time 120 \
  http://127.0.0.1:5173/api/health
if grep -Eq '^INFRACODE_MONITORING_ENABLED=true\r?$' .env; then
  "${compose[@]}" --profile monitoring up -d --build --wait --wait-timeout 180 metrics-exporter prometheus grafana
fi
printf '\nDeploy concluído: %s\n' "$commit"
