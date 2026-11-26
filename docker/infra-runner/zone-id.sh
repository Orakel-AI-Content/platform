#!/bin/sh
# ID da zona do domínio já existente na conta, para o plano adotá-la em vez de criá-la (bloco
# `import` de infra/site/import.tf). Chamado pelo `plan` do entrypoint só no modo de criação.
#
# Entrada pelo ambiente: CF_API (base da API), CLOUDFLARE_API_TOKEN, DOMAIN e
# CLOUDFLARE_ACCOUNT_ID. Saída: o ID no stdout, ou nada quando a zona não existe na conta.
# Código: 0 ok, 10 falha permanente, 20 transitória; a mensagem vai no stderr, sem o token.
set -eu

# O token vai pelo stdin do curl, nunca na linha de comando (como no Crawler Hints).
if ! response=$(printf 'header = "Authorization: Bearer %s"\n' "$CLOUDFLARE_API_TOKEN" |
  curl --silent --show-error --max-time 30 --config - -G -w '\n%{http_code}' \
    --data-urlencode "name=$DOMAIN" --data-urlencode "account.id=$CLOUDFLARE_ACCOUNT_ID" \
    "$CF_API/zones" 2>&1); then
  echo "Falha na consulta da zona $DOMAIN: $response" >&2
  exit 20
fi
status=$(printf '%s' "$response" | tail -n 1)
body=$(printf '%s' "$response" | sed '$d')

case "$status" in
  429 | 5??)
    echo "Falha na consulta da zona $DOMAIN: a API respondeu $status" >&2
    exit 20
    ;;
esac

if [ "$(printf '%s' "$body" | jq -r '.success // false' 2>/dev/null)" != true ]; then
  errors=$(printf '%s' "$body" | jq -r '[.errors[]?.message] | join("; ")' 2>/dev/null || true)
  echo "Falha na consulta da zona $DOMAIN (resposta $status): ${errors:-resposta inválida da API}" >&2
  exit 10
fi

# A API já filtra por nome e conta; o filtro de novo garante que outra zona nunca é adotada.
ids=$(printf '%s' "$body" | jq -r --arg name "$DOMAIN" --arg account "$CLOUDFLARE_ACCOUNT_ID" \
  '.result[]? | select(.name == $name and .account.id == $account) | .id')
if [ "$(printf '%s\n' "$ids" | grep -c .)" -gt 1 ]; then
  echo "Falha na consulta da zona $DOMAIN: mais de uma zona com o nome na conta" >&2
  exit 10
fi
printf '%s' "$ids"
