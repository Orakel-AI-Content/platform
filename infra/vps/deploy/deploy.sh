#!/bin/sh
# Deploy do Backoffice numa versão (ADR 0030), executado pelo bootstrap.sh a partir da pasta
# releases/<sha>/ extraída da imagem backoffice:<sha>: este script e o compose.yaml ao lado dele
# são sempre do mesmo commit da imagem.
#
# 1. Valida o compose, baixa as imagens e confere o ambiente com BACKOFFICE_TAG=<sha> só no
#    ambiente: uma falha aqui deixa o .env, o compose.yaml da raiz e os serviços como estavam. A
#    conferência roda o entrypoint check-env da imagem nova (`compose run --rm --no-deps`) para
#    cada serviço instalado que usa a imagem backoffice, com o .env real, e lista só os nomes das
#    variáveis que faltam, nunca os valores.
# 2. Grava BACKOFFICE_TAG=<sha> no .env e sobe os serviços já instalados com `up -d --wait`, em
#    duas fases, para o Backoffice não esperar o build de site em andamento:
#    a. tudo menos o build-runner e o docker-socket-proxy: o build-runner antigo segue no build
#       (as migrações são só aditivas, e ele convive com o banco já migrado);
#    b. o build-runner e o docker-socket-proxy: o stop_grace_period do build-runner faz a espera
#       pelo build; aqui não há espera própria. O proxy fica nesta fase porque recriá-lo antes
#       cortaria o Docker do build em andamento.
# 3. Com sucesso, o compose.yaml da versão vira o da raiz, para os comandos manuais do runbook.
#
# Sobem só os serviços que já têm container no projeto `orakel`: o que a instalação (seção 10 do
# runbook) ainda não criou, como o build-runner antes da workspace#108, fica de fora. Nada fora do
# projeto é tocado. Nenhum passo tenta de novo: a próxima tentativa é um novo deploy.
#
# Códigos de saída (lidos pelo deploy.yml):
#   0  a versão está no ar
#   1  outra falha (chamada errada, imagem que não baixa, serviços que não ficam prontos...)
#   3  barrada: o compose ou o ambiente da versão não fecham com o .env; nada foi trocado
#   4  revertida: a versão subiu e voltou à anterior (reservado para a volta automática)
# Sempre com a mensagem na saída de erro.
set -eu

ORAKEL_DIR="${ORAKEL_DIR:-/opt/orakel}"

EXIT_FAILED=1
EXIT_BARRED=3

die() {
  echo "deploy: $*" >&2
  exit "$EXIT_FAILED"
}

bar() {
  echo "deploy: barrada: $*" >&2
  exit "$EXIT_BARRED"
}

sha="${1:-}"
case "$sha" in
  '' | *[!0-9a-f]*) die "SHA inválido: $sha" ;;
esac
[ "${#sha}" -eq 40 ] || die "SHA inválido: $sha"

release="$(cd "$(dirname "$0")/.." && pwd)"
compose_file="$release/compose.yaml"
env_file="$ORAKEL_DIR/.env"
[ -f "$compose_file" ] || die "compose.yaml ausente em $release"
[ -f "$env_file" ] || die "$env_file ausente (seção 9 do runbook)"
grep -q '^BACKOFFICE_TAG=' "$env_file" || die "BACKOFFICE_TAG ausente em $env_file (seção 9 do runbook)"

compose() {
  docker compose --project-name orakel --project-directory "$ORAKEL_DIR" \
    --file "$compose_file" --profile production "$@"
}

echo "deploy: validando o compose de $sha"
BACKOFFICE_TAG="$sha" compose config --quiet ||
  bar "compose inválido com o .env atual (variável nova faltando? veja a mensagem acima)"

services="$(compose ps --all --format '{{.Service}}' | LC_ALL=C sort -u)"
[ -n "$services" ] || die "projeto orakel sem serviços instalados; faça a subida da seção 10 do runbook"
echo "deploy: serviços: $(echo "$services" | tr '\n' ' ')"

echo "deploy: baixando as imagens"
# shellcheck disable=SC2086 # um serviço por palavra, nomes do compose sem espaço
BACKOFFICE_TAG="$sha" compose pull --quiet $services || die "não consegui baixar as imagens de $sha"

# Conferência do ambiente: todos os serviços antes de barrar, para um deploy mostrar tudo o que
# falta. O check-env sai 1 com o ambiente inválido (a lista vai direto para a saída de erro);
# qualquer outro código é chamada errada ou erro do Docker, não barra.
checks="$(echo "$services" | grep -x -e backoffice-migrate -e backoffice-web -e backoffice-worker -e build-runner || true)"
invalid=""
for service in $checks; do
  echo "deploy: conferindo o ambiente de $service"
  rc=0
  BACKOFFICE_TAG="$sha" compose run --rm --no-deps --no-TTY "$service" \
    node src/bin/check-env.ts "$service" || rc=$?
  case "$rc" in
    0) ;;
    1) invalid="$invalid $service" ;;
    *) die "a conferência do ambiente de $service saiu com o código $rc em $sha" ;;
  esac
done
[ -z "$invalid" ] ||
  bar "o .env não atende ao ambiente de$invalid em $sha (variáveis listadas acima); acrescente-as e faça um novo deploy"

tmp_env="$env_file.tmp.$$"
trap 'rm -f "$tmp_env"' EXIT
(umask 077 && sed "s/^BACKOFFICE_TAG=.*/BACKOFFICE_TAG=$sha/" "$env_file" >"$tmp_env")
mv "$tmp_env" "$env_file"
echo "deploy: BACKOFFICE_TAG=$sha gravado em $env_file"

# Fase b: os serviços que esperam o build; fase a: o resto.
builds="$(echo "$services" | grep -x -e build-runner -e docker-socket-proxy || true)"
backoffice="$(echo "$services" | grep -v -x -e build-runner -e docker-socket-proxy || true)"

up() {
  # shellcheck disable=SC2086 # um serviço por palavra, nomes do compose sem espaço
  compose up --detach --wait $1 ||
    die "os serviços não ficaram prontos em $sha; veja docker compose ps -a e docker compose logs <serviço>"
}

if [ -n "$backoffice" ]; then
  echo "deploy: subindo o Backoffice em $sha"
  up "$backoffice"
fi
if [ -n "$builds" ]; then
  echo "deploy: subindo o build-runner em $sha (espera o build em andamento terminar)"
  up "$builds"
fi

tmp_compose="$ORAKEL_DIR/compose.yaml.tmp.$$"
trap 'rm -f "$tmp_compose"' EXIT
cp "$compose_file" "$tmp_compose"
mv "$tmp_compose" "$ORAKEL_DIR/compose.yaml"

compose ps --all
echo "deploy: $sha no ar"
