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
#    a. tudo menos o build-runner e o docker-socket-proxy, com prazo (WAIT_TIMEOUT_S): o
#       build-runner antigo segue no build (as migrações são só aditivas, e ele convive com o banco
#       já migrado);
#    b. o build-runner e o docker-socket-proxy: o stop_grace_period do build-runner faz a espera
#       pelo build; aqui não há prazo próprio. O proxy fica nesta fase porque recriá-lo antes
#       cortaria o Docker do build em andamento.
#    Entre as fases, a saúde da versão nova (workspace#132):
#    - a sonda (src/bin/probe.ts, num `compose run` do backoffice-worker) prova que o
#      processamento em segundo plano funciona, em até PROBE_TIMEOUT_S;
#    - por WINDOW_S, nenhum container do projeto reinicia ou sai (o backoffice-migrate é one-shot
#      e sai por desenho) e quem tem healthcheck, como o backoffice-web, segue healthy.
# 3. Com sucesso, o compose.yaml da versão vira o da raiz, para os comandos manuais do runbook.
#
# Volta automática: uma falha na fase a, na sonda, na janela ou na fase b devolve o BACKOFFICE_TAG
# anterior ao .env e sobe as duas fases de novo com o compose.yaml da raiz, que até aqui é o da
# versão anterior. A volta só roda `up`: nunca `down`, volume ou comando no banco, porque as
# migrações são só aditivas e os dados ficam. A versão revertida não é tentada de novo.
#
# Sobem só os serviços que já têm container no projeto `orakel`: o que a instalação (seção 10 do
# runbook) ainda não criou, como o build-runner antes da workspace#108, fica de fora. Nada fora do
# projeto é tocado. Nenhum passo tenta de novo: a próxima tentativa é um novo deploy.
#
# Códigos de saída (lidos pelo deploy.yml):
#   0  a versão está no ar
#   1  outra falha (chamada errada, imagem que não baixa, volta que também falha...)
#   3  barrada: o compose ou o ambiente da versão não fecham com o .env; nada foi trocado
#   4  revertida: a versão subiu, não ficou saudável e a anterior voltou
# Sempre com a mensagem na saída de erro.
set -eu

ORAKEL_DIR="${ORAKEL_DIR:-/opt/orakel}"

# Prazos, em segundos. Pior caso da troca até a anterior de volta: a fase a no prazo, a sonda, a
# janela e a volta no prazo, abaixo dos 5 min do workspace#132 (o teste confere a soma).
WAIT_TIMEOUT_S=80
# O probe.ts para sozinho em 55 s (PROBE_TIMEOUT_MS), com folga para a partida do container.
PROBE_TIMEOUT_S=60
WINDOW_S=60

EXIT_FAILED=1
EXIT_BARRED=3
EXIT_REVERTED=4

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

# compose_in <arquivo> <args>: o compose do projeto com o arquivo de uma versão; compose usa o da
# versão nova.
compose_in() {
  file="$1"
  shift
  docker compose --project-name orakel --project-directory "$ORAKEL_DIR" \
    --file "$file" --profile production "$@"
}

compose() {
  compose_in "$compose_file" "$@"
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

previous="$(sed -n 's/^BACKOFFICE_TAG=//p' "$env_file" | head -n 1)"
root_compose="$ORAKEL_DIR/compose.yaml"
tmp_env="$env_file.tmp.$$"
tmp_compose="$root_compose.tmp.$$"
trap 'rm -f "$tmp_env" "$tmp_compose"' EXIT

write_tag() {
  (umask 077 && sed "s/^BACKOFFICE_TAG=.*/BACKOFFICE_TAG=$1/" "$env_file" >"$tmp_env")
  mv "$tmp_env" "$env_file"
  echo "deploy: BACKOFFICE_TAG=$1 gravado em $env_file"
}

write_tag "$sha"

# Fase b: os serviços que esperam o build; fase a: o resto.
builds="$(echo "$services" | grep -x -e build-runner -e docker-socket-proxy || true)"
backoffice="$(echo "$services" | grep -v -x -e build-runner -e docker-socket-proxy || true)"

# up <arquivo> <serviços> [opções do up]: devolve o código do compose; quem chama decide entre
# voltar e falhar.
up() {
  [ -n "$2" ] || return 0
  # shellcheck disable=SC2086 # um serviço por palavra, nomes do compose sem espaço
  compose_in "$1" up --detach --wait ${3:-} $2
}

# Volta à versão anterior pelo compose.yaml da raiz, com prazo nas duas fases (o build em
# andamento já foi parado pela fase b que falhou, ou segue no build-runner antigo, que o `up` não
# recria). Sai revertida, ou outra falha se a anterior também não sobe.
revert() {
  reason="$1"
  echo "deploy: $sha não ficou saudável ($reason)" >&2
  if [ -z "$previous" ] || [ "$previous" = "$sha" ]; then
    die "$sha não ficou saudável ($reason) e não há versão anterior para voltar; siga o runbook"
  fi
  [ -f "$root_compose" ] ||
    die "$sha não ficou saudável ($reason) e $root_compose da versão anterior está ausente; siga o runbook"
  echo "deploy: voltando a $previous com $root_compose"
  write_tag "$previous"
  if ! up "$root_compose" "$backoffice" "--wait-timeout $WAIT_TIMEOUT_S" ||
    ! up "$root_compose" "$builds" "--wait-timeout $WAIT_TIMEOUT_S"; then
    die "$sha não ficou saudável ($reason) e a volta a $previous também falhou; veja docker compose ps -a e siga o runbook"
  fi
  compose_in "$root_compose" ps --all
  echo "deploy: revertida: $sha → $previous; motivo: $reason" >&2
  exit "$EXIT_REVERTED"
}

# Retrato dos containers do projeto, um por linha: serviço, reinícios, estado e saúde ("-" sem
# healthcheck). O backoffice-migrate fica de fora: é one-shot e sai depois de migrar.
snapshot() {
  ids="$(compose ps --all --quiet)"
  [ -n "$ids" ] || return 0
  # shellcheck disable=SC2086 # um id por palavra
  docker inspect --format \
    '{{index .Config.Labels "com.docker.compose.service"}} {{.RestartCount}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' \
    $ids | grep -v '^backoffice-migrate ' | LC_ALL=C sort
}

# Serviços que reiniciaram, saíram ou não estão healthy entre os dois retratos, separados por
# espaço; vazio quando a janela passou.
unstable() {
  echo "$2" | while read -r service restarts state health; do
    [ -n "$service" ] || continue
    before="$(echo "$1" | awk -v s="$service" '$1 == s { print $2; exit }')"
    if [ "$restarts" != "${before:-$restarts}" ] || [ "$state" != running ] ||
      { [ "$health" != healthy ] && [ "$health" != - ]; }; then
      printf ' %s' "$service"
    fi
  done
}

echo "deploy: subindo o Backoffice em $sha"
up "$compose_file" "$backoffice" "--wait-timeout $WAIT_TIMEOUT_S" ||
  revert "up: os serviços do Backoffice não ficaram prontos em ${WAIT_TIMEOUT_S} s"

if echo "$services" | grep -qx backoffice-worker; then
  echo "deploy: sonda do processamento em segundo plano (até ${PROBE_TIMEOUT_S} s)"
  compose run --rm --no-deps --no-TTY backoffice-worker node src/bin/probe.ts ||
    revert "sonda: o backoffice-worker não processou a sonda (veja a mensagem acima)"
fi

echo "deploy: observando os containers por ${WINDOW_S} s"
before="$(snapshot)"
sleep "$WINDOW_S"
after="$(snapshot)"
bad="$(unstable "$before" "$after")"
[ -z "$bad" ] || revert "reinício: reiniciou, saiu ou não está healthy na janela de ${WINDOW_S} s:$bad"

if [ -n "$builds" ]; then
  echo "deploy: subindo o build-runner em $sha (espera o build em andamento terminar)"
  up "$compose_file" "$builds" || revert "up: o build-runner não ficou pronto em $sha"
fi

cp "$compose_file" "$tmp_compose"
mv "$tmp_compose" "$root_compose"

compose ps --all
echo "deploy: $sha no ar"
