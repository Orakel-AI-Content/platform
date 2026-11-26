#!/bin/sh
# Teste do summary.jq (resumo do plano no infra-plan.json): planos `tofu show -json` fixos contra
# o resumo esperado. Roda no job `infra` do CI e localmente com `docker/infra-runner/test/summary.sh`
# (só precisa do jq). Casos:
#   create   zona inexistente: toda a infra do módulo site em create, a zona incluída
#   adopt    zona já existente na conta, importada sem diferença (no-op): fora do resumo, e o
#            resto em create
#   destroy  toda a infra do módulo site em delete
set -eu
dir=$(dirname "$0")
failures=0
for case in create adopt destroy; do
  actual=$(jq -c -f "$dir/../summary.jq" "$dir/$case-plan.json")
  expected=$(jq -c . "$dir/$case-summary.json")
  if [ "$actual" != "$expected" ]; then
    echo "summary.jq: o resumo do plano $case diverge do esperado" >&2
    printf 'esperado: %s\nobtido:   %s\n' "$expected" "$actual" >&2
    failures=$((failures + 1))
  else
    echo "summary.jq: resumo do plano $case ok ($(printf '%s' "$actual" | jq length) recursos)"
  fi
done
[ "$failures" = 0 ]
