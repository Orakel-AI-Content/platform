#!/bin/sh
# Ensaio do perfil production no runner (CI e deploy.yml), nunca na VPS: as redes do
# compose.yaml têm nome fixo (orakel-*). Cria e inicia todos os serviços do perfil com os
# valores falsos do rehearse.env e a imagem substituta do rehearse.override.yaml, e sai com
# código diferente de zero quando o Compose recusa criar ou iniciar algum deles. Pega o que o
# `config` e o `create` aceitam e só o `start` recusa, como `read_only: true` com
# `configs.content`.
#
# Não julga a saúde dos processos: o cloudflared cai depois de iniciar, porque a credencial é
# falsa, e o start já terminou. Quem confere a saúde é o deploy.sh na VPS. No fim, apaga o
# projeto do ensaio, com os volumes.
set -eu

die() {
  echo "rehearse: $*" >&2
  exit 1
}

# Com uma rede orakel-* já existente (a VPS ou o ambiente local), os containers do ensaio
# entrariam nela, e o postgres falso responderia pelo mesmo nome que o real.
existing="$(docker network ls --quiet --filter name=^orakel-)"
[ -z "$existing" ] || die "há redes orakel-* neste Docker; o ensaio só roda num Docker sem o Orakel (runner descartável)"

deploy_dir="$(cd "$(dirname "$0")" && pwd)"
vps_dir="$(dirname "$deploy_dir")"
tmp_dir="$(mktemp -d)"

# Credencial falsa do Tunnel: o compose.yaml a monta por bind mount, e o arquivo precisa existir.
CLOUDFLARED_CREDENTIALS_FILE="$tmp_dir/credentials.json"
export CLOUDFLARED_CREDENTIALS_FILE
printf '%s\n' '{"AccountTag":"rehearse","TunnelID":"00000000-0000-0000-0000-000000000000","TunnelSecret":"cmVoZWFyc2U="}' \
  >"$CLOUDFLARED_CREDENTIALS_FILE"
chmod 644 "$CLOUDFLARED_CREDENTIALS_FILE"

compose() {
  docker compose --project-name orakel-rehearse --project-directory "$vps_dir" \
    --file "$vps_dir/compose.yaml" --file "$deploy_dir/rehearse.override.yaml" \
    --env-file "$deploy_dir/rehearse.env" --profile production "$@"
}

cleanup() {
  # Timeout 0: o sleep da imagem substituta não trata o SIGTERM, e o build-runner esperaria o
  # stop_grace_period inteiro.
  compose down --volumes --timeout 0 >/dev/null 2>&1 || true
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

echo "rehearse: criando os serviços do perfil production"
compose create || die "o Compose recusou criar os serviços (veja a mensagem acima)"

echo "rehearse: iniciando os serviços"
compose start || die "o Compose recusou iniciar os serviços (veja a mensagem acima)"

echo "rehearse: o Compose aceitou criar e iniciar todos os serviços do perfil production"
