#!/usr/bin/env sh
# Compose do ambiente local: base da VPS + override local, com as variáveis de .env.local
# (ou de ORAKEL_ENV_FILE, para rodar com outro arquivo — por exemplo, no CI). Com
# LOCAL_AUDIENCE=1, também o perfil audience e o compose.audience.yaml (ClickHouse e
# consolidação da audiência).
set -eu
cd "$(dirname "$0")/../.."
# Lê o arquivo de variáveis (ENV_FILE) e sai se ele faltar.
. infra/local/lib.sh
# Antes do compose: com um arquivo de variáveis defasado, lista as obrigatórias que faltam.
check_env_names
# No Linux, o docker-socket-proxy precisa do gid do grupo dono do socket (o 0 do .env.example é o
# do Docker Desktop). Sem DOCKER_SOCKET_GID no shell, vale o do socket; o shell tem precedência
# sobre o --env-file.
if [ "$(uname -s)" = Linux ] && [ -z "${DOCKER_SOCKET_GID:-}" ] && [ -S /var/run/docker.sock ]; then
  DOCKER_SOCKET_GID=$(stat -c %g /var/run/docker.sock)
  export DOCKER_SOCKET_GID
fi
if audience_on; then
  set -- --profile audience -f infra/local/compose.audience.yaml "$@"
fi
exec docker compose --env-file "$ENV_FILE" \
  -f infra/vps/compose.yaml \
  -f infra/local/compose.override.yaml "$@"
