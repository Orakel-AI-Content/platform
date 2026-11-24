#!/bin/sh
# Teste do summary.sh (resumo do job `deploy` do deploy.yml): para cada código do contrato de
# saída do deploy.sh (0, 3, 4, outro e o 255 do ssh) e para o step pulado, um log simulado
# contra o resumo esperado, inteiro. A saída do próprio ssh, que traz o host, nunca entra no
# resumo. Roda no job `infra` do CI e localmente com `infra/vps/deploy/test/summary.sh`.
set -eu
dir="$(cd "$(dirname "$0")" && pwd)"
summary="$dir/../summary.sh"
# shellcheck source=lib.sh
. "$dir/lib.sh"

sha=0123456789abcdef0123456789abcdef01234567
old=fedcba9876543210fedcba9876543210fedcba98
SHA="$sha"
COMMIT_URL="https://github.com/org/repo/commit/$sha"
export SHA COMMIT_URL

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

header="## Deploy do Backoffice

- Versão: [\`$sha\`]($COMMIT_URL)"

# check <nome> <resultado do step> <código> <log> <linhas esperadas depois do cabeçalho>
check() {
  name="$1"
  if ! actual="$(sh "$summary" "$2" "$3" "$4" 2>"$work/err")"; then
    fail "$name: o summary.sh falhou: $(cat "$work/err")"
    return 0
  fi
  expected="$header
$5"
  if [ "$actual" != "$expected" ]; then
    fail "$name: resumo diverge do esperado
--- esperado
$expected
--- obtido
$actual"
  elif printf '%s\n' "$actual" | grep -q 'ssh: \|vps\.exemplo'; then
    fail "$name: a saída do ssh entrou no resumo"
  else
    ok "$name"
  fi
}

# Log com a saída do ssh antes e depois das linhas do deploy.sh.
log() {
  file="$work/$1.log"
  {
    echo "Warning: Permanently added 'vps.exemplo' (ED25519) to the list of known hosts."
    shift
    for line in "$@"; do echo "$line"; done
    echo 'ssh: connect to host vps.exemplo port 22: Connection reset'
  } >"$file"
  echo "$file"
}

check 'no ar (0)' success 0 \
  "$(log ok "deploy: subindo o Backoffice em $sha" "deploy: $sha no ar")" \
  '- Resultado: no ar'

check 'barrada (3)' failure 3 \
  "$(log barred 'deploy: validando o compose' 'deploy: barrada: falta ACCESS_AUD no backoffice-web')" \
  '- Resultado: barrada: nada foi trocado na VPS
- Motivo: falta ACCESS_AUD no backoffice-web'

check 'revertida (4)' failure 4 \
  "$(log reverted "deploy: $sha não ficou saudável (backoffice-web unhealthy)" \
    "deploy: voltando a $old com compose.yaml" \
    "deploy: revertida: $sha → $old; motivo: backoffice-web unhealthy")" \
  "- Resultado: revertida: a versão subiu, não ficou saudável e a anterior voltou
- Versão que voltou: \`$old\`
- Motivo: backoffice-web unhealthy"

check 'falhou (1)' failure 1 \
  "$(log failed 'deploy: baixando as imagens' 'deploy: o pull da imagem falhou')" \
  '- Resultado: falhou (código 1, failure)
- Motivo: o pull da imagem falhou'

check 'falhou no ssh (255)' failure 255 "$(log ssh)" \
  '- Resultado: falhou (código 255, failure)'

check 'step pulado' skipped '' "$work/inexistente.log" \
  '- Resultado: não executado (falha antes da conexão)'

check 'código ausente' failure '' "$work/inexistente.log" \
  '- Resultado: falhou (código ausente, failure)'

finish
