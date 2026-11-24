#!/bin/sh
# Resumo do deploy no job `deploy` do .github/workflows/deploy.yml (workspace#132): traduz o
# resultado do step `ssh` e o código de saída do deploy.sh em no ar, barrada, revertida ou
# falhou, e escreve o markdown no stdout (o step o acrescenta ao GITHUB_STEP_SUMMARY).
#
# Contrato de saída do deploy.sh: 0 no ar, 3 barrada, 4 revertida, outro código falhou (255 é
# o próprio ssh). O motivo e a versão que voltou vêm das linhas `deploy: barrada: …` e
# `deploy: revertida: <sha> → <anterior>; motivo: …`. Só as linhas `deploy: …` entram no
# resumo, nunca a saída do próprio ssh, que traz o host.
#
# Uso: SHA=<sha> COMMIT_URL=<url> summary.sh <resultado do step> <código> <log>
# Testado por infra/vps/deploy/test/summary.sh.
set -eu

outcome="$1"
code="$2"
log="$3"
: "${SHA:?defina SHA}"
: "${COMMIT_URL:?defina COMMIT_URL}"

# Última linha `deploy: <prefixo>…` do log, sem o prefixo; log ausente conta como vazio.
last() {
  [ -f "$log" ] || return 0
  sed -n "s/^deploy: $1//p" "$log" | tail -n 1
}

previous=''
reason=''
if [ "$outcome" = skipped ]; then
  result='não executado (falha antes da conexão)'
else
  case "$code" in
    0) result='no ar' ;;
    3)
      result='barrada: nada foi trocado na VPS'
      reason="$(last 'barrada: ')"
      ;;
    4)
      result='revertida: a versão subiu, não ficou saudável e a anterior voltou'
      line="$(last 'revertida: ')"
      previous="$(printf '%s\n' "$line" | sed -n 's/^[^ ]* → \([^;]*\);.*/\1/p')"
      reason="${line#*; motivo: }"
      ;;
    *)
      result="falhou (código ${code:-ausente}, $outcome)"
      reason="$(last '')"
      ;;
  esac
fi

echo '## Deploy do Backoffice'
echo
echo "- Versão: [\`$SHA\`]($COMMIT_URL)"
echo "- Resultado: $result"
[ -z "$previous" ] || echo "- Versão que voltou: \`$previous\`"
[ -z "$reason" ] || echo "- Motivo: $reason"
