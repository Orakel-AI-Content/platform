#!/bin/sh
# Teste do zone-id.sh (adoção da zona já existente na conta): a API da Cloudflare trocada por
# respostas fixas (CF_API=file://…; o curl ignora a query no file://). Roda no job `infra` do CI
# e localmente com `docker/infra-runner/test/zone-id.sh` (precisa de curl e jq).
set -eu
dir=$(cd "$(dirname "$0")" && pwd)
script="$dir/../zone-id.sh"
api=$(mktemp -d)
trap 'rm -rf "$api"' EXIT

export CLOUDFLARE_API_TOKEN=token-de-teste DOMAIN=minhahorta.net CLOUDFLARE_ACCOUNT_ID=conta-1
failures=0

# Caso: nome, resposta da API em zones, saída e código esperados.
check() {
  name=$1 response=$2 expected_out=$3 expected_code=$4
  mkdir -p "$api/$name"
  printf '%s' "$response" >"$api/$name/zones"
  code=0
  out=$(CF_API="file://$api/$name" "$script" 2>"$api/$name.err") || code=$?
  if [ "$out" != "$expected_out" ] || [ "$code" != "$expected_code" ]; then
    printf 'zone-id.sh: %s: esperado "%s" (código %s), obtido "%s" (código %s)\n' \
      "$name" "$expected_out" "$expected_code" "$out" "$code" >&2
    cat "$api/$name.err" >&2
    failures=$((failures + 1))
  elif grep -q token-de-teste "$api/$name.err"; then
    echo "zone-id.sh: $name: a mensagem repete o token" >&2
    failures=$((failures + 1))
  fi
}

check zona-existente \
  '{"success":true,"errors":[],"result":[{"id":"zona-1","name":"minhahorta.net","account":{"id":"conta-1"}}]}' \
  zona-1 0
check zona-inexistente '{"success":true,"errors":[],"result":[]}' '' 0
check zona-de-outra-conta \
  '{"success":true,"errors":[],"result":[{"id":"zona-2","name":"minhahorta.net","account":{"id":"conta-2"}}]}' \
  '' 0
check recusada '{"success":false,"errors":[{"code":10000,"message":"Authentication error"}],"result":null}' '' 10
check resposta-invalida 'não é JSON' '' 10

# Sem conexão com a API: transitória.
code=0
CF_API=http://127.0.0.1:9 "$script" >/dev/null 2>&1 || code=$?
if [ "$code" != 20 ]; then
  echo "zone-id.sh: sem conexão: esperado o código 20, obtido $code" >&2
  failures=$((failures + 1))
fi

[ "$failures" = 0 ] || exit 1
echo "zone-id.sh: consulta da zona ok (6 casos)"
