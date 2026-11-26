#!/bin/sh
# Deploy do Backoffice numa versão (ADR 0030), executado pelo bootstrap.sh a partir da pasta
# releases/<sha>/ extraída da imagem backoffice:<sha>: este script e o compose.yaml ao lado dele
# são sempre do mesmo commit da imagem.
#
# 1. Gera o .env candidato (ADR 0031): decifra o production.env da versão com a imagem oficial do
#    sops, presa por digest, e a chave $ORAKEL_DIR/age.key montada só para leitura, num temporário
#    600 ao lado do .env, e acrescenta BACKOFFICE_TAG=<sha>. Nenhum valor decifrado vai para a
#    saída.
# 2. Com o candidato (`--env-file`), valida o compose, baixa as imagens e confere o ambiente: uma
#    falha aqui, ou na decifragem, deixa o .env, o compose.yaml da raiz e os serviços como
#    estavam. Com o build-runner instalado, baixa também a infra-runner:<sha>, que não é serviço
#    do compose e que o build-runner não baixa sozinho (o pacote no GHCR é privado). A
#    conferência roda o entrypoint check-env da imagem nova (`compose run --rm --no-deps`) para
#    cada serviço instalado que usa a imagem backoffice e lista só os nomes das variáveis que
#    faltam, nunca os valores. Depois, cria as redes do compose que nenhum serviço usa
#    (UNUSED_NETWORKS) e que faltam no host; uma falha aqui também não troca nada.
# 3. Guarda o .env atual e põe o candidato no lugar. Sobe os serviços já instalados com
#    `up -d --wait`, em duas fases, para o Backoffice não esperar o build de site em andamento:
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
# 4. Com sucesso, o compose.yaml da versão vira o da raiz, para os comandos manuais do runbook.
#
# Volta automática: uma falha na fase a, na sonda, na janela ou na fase b devolve o .env anterior
# inteiro (valores e BACKOFFICE_TAG) e sobe as duas fases de novo com o compose.yaml da raiz, que
# até aqui é o da versão anterior. A volta só roda `up`: nunca `down`, volume ou comando no banco, porque as
# migrações são só aditivas e os dados ficam. A versão revertida não é tentada de novo.
#
# Sobem só os serviços que já têm container no projeto `orakel`: o que a instalação (seção 10 do
# runbook) ainda não criou, como o build-runner antes da workspace#108, fica de fora. Nada fora do
# projeto é tocado. Nenhum passo tenta de novo: a próxima tentativa é um novo deploy.
#
# Códigos de saída (lidos pelo deploy.yml):
#   0  a versão está no ar
#   1  outra falha (chamada errada, imagem que não baixa, volta que também falha...)
#   3  barrada: o production.env da versão não decifra (arquivo, chave ou sops), ou o compose ou o
#      ambiente da versão não fecham com ele; nada foi trocado
#   4  revertida: a versão subiu, não ficou saudável e a anterior voltou
# Sempre com a mensagem na saída de erro.
#
# `deploy.sh networks <projeto>` só cria as redes de UNUSED_NETWORKS, com o rótulo do projeto, e
# sai: o rehearse.sh exercita assim o mesmo passo, no projeto do ensaio.
set -eu

ORAKEL_DIR="${ORAKEL_DIR:-/opt/orakel}"

# Prazos, em segundos. Pior caso da troca até a anterior de volta: a fase a no prazo, a sonda, a
# janela e a volta no prazo, abaixo dos 5 min do workspace#132 (o teste confere a soma).
WAIT_TIMEOUT_S=80
# O probe.ts para sozinho em 55 s (PROBE_TIMEOUT_MS), com folga para a partida do container.
PROBE_TIMEOUT_S=60
WINDOW_S=60

# Imagem oficial do sops (runbook, 9.8), presa por tag de minor + digest.
SOPS_IMAGE=ghcr.io/getsops/sops:v3.13.3@sha256:857f5a151ac0b2bfc55c1e4e5581d66fb8e268e4d106b38e74191f3bac9d58ea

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

# Redes nomeadas do compose.yaml que nenhum serviço de produção usa, como <chave>=<nome>. O
# Compose descarta do modelo a rede sem serviço e não a cria, mas o build-runner cria nela, pelo
# nome, os containers efêmeros (BUILD_PUBLISH_NETWORK: infra-runner, publish e rollback), e o
# docker-socket-proxy não libera rotas de rede. O rehearse.sh confere a lista contra o
# compose.yaml e o env.ts do Backoffice.
UNUSED_NETWORKS='publish=orakel-publish'

# ensure_networks <projeto>: cria cada rede de UNUSED_NETWORKS que falta, com os rótulos que o
# Compose dá às redes dele (assim ele a adota se um serviço passar a usá-la). Rede existente,
# como a criada à mão com os mesmos rótulos, fica como está; nenhuma é removida.
ensure_networks() {
  for entry in $UNUSED_NETWORKS; do
    key="${entry%%=*}"
    name="${entry#*=}"
    if docker network inspect "$name" >/dev/null 2>&1; then
      echo "deploy: rede $name já existe"
      continue
    fi
    echo "deploy: criando a rede $name"
    docker network create --label "com.docker.compose.project=$1" \
      --label "com.docker.compose.network=$key" "$name" >/dev/null ||
      die "não consegui criar a rede $name (veja a mensagem acima)"
  done
}

if [ "${1:-}" = networks ]; then
  case "${2:-}" in
    '' | [!a-z0-9]* | *[!a-z0-9_-]*) die "projeto inválido: ${2:-}" ;;
  esac
  ensure_networks "$2"
  exit 0
fi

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

encrypted="$release/production.env"
age_key="$ORAKEL_DIR/age.key"
previous="$(sed -n 's/^BACKOFFICE_TAG=//p' "$env_file" | head -n 1)"
root_compose="$ORAKEL_DIR/compose.yaml"
# Temporários ao lado do .env (o mv é atômico no mesmo sistema de arquivos), apagados em qualquer
# saída: o candidato e o .env anterior guardado têm valores em claro.
candidate="$env_file.tmp.$$"
saved_env="$env_file.prev.tmp.$$"
tmp_compose="$root_compose.tmp.$$"
trap 'rm -f "$candidate" "$saved_env" "$tmp_compose"' EXIT
trap 'exit "$EXIT_FAILED"' HUP INT TERM

# O .env que o compose usa: o candidato até a troca, depois o da raiz.
active_env="$candidate"

# compose_in <arquivo> <args>: o compose do projeto com o arquivo de uma versão; compose usa o da
# versão nova.
compose_in() {
  file="$1"
  shift
  docker compose --project-name orakel --project-directory "$ORAKEL_DIR" \
    --env-file "$active_env" --file "$file" --profile production "$@"
}

compose() {
  compose_in "$compose_file" "$@"
}

[ -f "$encrypted" ] || bar "production.env ausente em $sha (seção 9 do runbook)"
[ -f "$age_key" ] || bar "$age_key ausente (seção 9.3 do runbook)"
echo "deploy: decifrando o production.env de $sha"
# Só a saída de erro do sops chega ao log; os valores vão direto para o candidato.
(umask 077 && docker run --rm \
  -v "$age_key:/age.key:ro" -e SOPS_AGE_KEY_FILE=/age.key \
  -v "$encrypted:/production.env:ro" \
  "$SOPS_IMAGE" decrypt --input-type dotenv --output-type dotenv /production.env >"$candidate") ||
  bar "não consegui decifrar o production.env de $sha com $age_key (veja a mensagem acima)"
# A última linha decifrada pode vir sem quebra de linha.
[ -z "$(tail -c 1 "$candidate")" ] || echo >>"$candidate"
echo "BACKOFFICE_TAG=$sha" >>"$candidate"

echo "deploy: validando o compose de $sha"
compose config --quiet ||
  bar "compose inválido com o production.env de $sha (variável nova faltando? veja a mensagem acima)"

services="$(compose ps --all --format '{{.Service}}' | LC_ALL=C sort -u)"
[ -n "$services" ] || die "projeto orakel sem serviços instalados; faça a subida da seção 10 do runbook"
echo "deploy: serviços: $(echo "$services" | tr '\n' ' ')"

echo "deploy: baixando as imagens"
# shellcheck disable=SC2086 # um serviço por palavra, nomes do compose sem espaço
compose pull --quiet $services || die "não consegui baixar as imagens de $sha"

# A infra-runner não é serviço do compose: o build-runner cria o container dela pela API do
# Docker, sem credencial do GHCR, e só a encontra se ela já estiver no host. O nome vem do
# compose resolvido (INFRA_RUNNER_IMAGE do build-runner), o mesmo que o build-runner pede; a
# tag é o SHA (INFRA_RUNNER_TAG = BACKOFFICE_TAG).
if echo "$services" | grep -qx build-runner; then
  infra_image="$(compose config build-runner | sed -n 's/^ *INFRA_RUNNER_IMAGE: *//p' | head -n 1 | tr -d "\"'")"
  [ -n "$infra_image" ] || die "INFRA_RUNNER_IMAGE ausente no compose de $sha"
  infra_image="$infra_image:$sha"
  echo "deploy: baixando $infra_image"
  docker pull --quiet "$infra_image" >/dev/null || die "não consegui baixar $infra_image"
fi

# Conferência do ambiente: todos os serviços antes de barrar, para um deploy mostrar tudo o que
# falta. O check-env sai 1 com o ambiente inválido (a lista vai direto para a saída de erro);
# qualquer outro código é chamada errada ou erro do Docker, não barra.
checks="$(echo "$services" | grep -x -e backoffice-migrate -e backoffice-web -e backoffice-worker -e build-runner || true)"
invalid=""
for service in $checks; do
  echo "deploy: conferindo o ambiente de $service"
  rc=0
  compose run --rm --no-deps --no-TTY "$service" \
    node src/bin/check-env.ts "$service" || rc=$?
  case "$rc" in
    0) ;;
    1) invalid="$invalid $service" ;;
    *) die "a conferência do ambiente de $service saiu com o código $rc em $sha" ;;
  esac
done
[ -z "$invalid" ] ||
  bar "o production.env de $sha não atende ao ambiente de$invalid (variáveis listadas acima); acrescente-as e faça um novo deploy"

ensure_networks orakel

(umask 077 && cp "$env_file" "$saved_env")
mv "$candidate" "$env_file"
active_env="$env_file"
echo "deploy: $env_file gerado para $sha"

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
  mv "$saved_env" "$env_file"
  echo "deploy: $env_file anterior restaurado"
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
