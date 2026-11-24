#!/bin/sh
# Teste do bootstrap.sh: a validação do SHA recusa tudo que não for 40 caracteres de [0-9a-f]
# sem chamar o Docker, e um SHA válido executa o deploy.sh extraído da imagem, não o local.
# Roda no job `infra` do CI e localmente com `infra/vps/deploy/test/bootstrap.sh`.
set -eu
dir="$(cd "$(dirname "$0")" && pwd)"
bootstrap="$dir/../bootstrap.sh"
# shellcheck source=lib.sh
. "$dir/lib.sh"

sha=0123456789abcdef0123456789abcdef01234567

refuses() {
  name="$1"
  setup
  if SSH_ORIGINAL_COMMAND="$2" sh "$bootstrap" >/dev/null 2>"$work/err"; then
    fail "$name: aceito"
  elif [ -s "$FAKE_LOG" ]; then
    fail "$name: recusado, mas chamou o docker: $(cat "$FAKE_LOG")"
  elif ! grep -q 'pedido recusado' "$work/err"; then
    fail "$name: recusado sem a mensagem"
  else
    ok "$name: recusado sem chamar o docker"
  fi
  teardown
}

unset SSH_ORIGINAL_COMMAND
refuses "comando vazio" ""
refuses "SHA curto" "0123456"
refuses "SHA de 39 caracteres" "${sha%7}"
refuses "SHA de 41 caracteres" "${sha}8"
refuses "letra fora de hex" "g123456789abcdef0123456789abcdef01234567"
refuses "hex maiúsculo" "0123456789ABCDEF0123456789abcdef01234567"
refuses "argumento extra" "$sha extra"
refuses "comando encadeado" "$sha;id"
refuses "quebra de linha" "$sha
id"

# Sem SSH_ORIGINAL_COMMAND (chamada fora do forced command).
setup
if sh "$dir/../bootstrap.sh" >/dev/null 2>&1; then fail "sem SSH_ORIGINAL_COMMAND: aceito"; else ok "sem SSH_ORIGINAL_COMMAND: recusado"; fi
teardown

# SHA válido: a "imagem" traz um deploy.sh próprio, que só registra a chamada.
setup
FAKE_IMAGE="$work/image"
export FAKE_IMAGE
mkdir -p "$FAKE_IMAGE/repo/infra/vps/deploy"
cat >"$FAKE_IMAGE/repo/infra/vps/deploy/deploy.sh" <<'SH'
echo "deploy da imagem: $1 em $(cd "$(dirname "$0")/.." && pwd)" >"$ORAKEL_DIR/ran"
SH
echo 'name: orakel' >"$FAKE_IMAGE/repo/infra/vps/compose.yaml"
if ! SSH_ORIGINAL_COMMAND="$sha" sh "$bootstrap" >/dev/null 2>"$work/err"; then
  fail "SHA válido: falhou: $(cat "$work/err")"
elif [ "$(cat "$ORAKEL_DIR/ran")" != "deploy da imagem: $sha em $(cd "$ORAKEL_DIR/releases/$sha" && pwd)" ]; then
  fail "SHA válido: não executou o deploy.sh extraído: $(cat "$ORAKEL_DIR/ran" 2>/dev/null)"
elif ! grep -qx "pull --quiet ghcr.io/orakel-ai-content/backoffice:$sha" "$FAKE_LOG"; then
  fail "SHA válido: sem o pull da imagem do SHA: $(cat "$FAKE_LOG")"
elif ! grep -qx "create --name orakel-deploy-extract-$sha ghcr.io/orakel-ai-content/backoffice:$sha" "$FAKE_LOG"; then
  fail "SHA válido: sem o container de extração: $(cat "$FAKE_LOG")"
elif [ "$(tail -n 1 "$FAKE_LOG")" != "rm -f orakel-deploy-extract-$sha" ]; then
  fail "SHA válido: o container de extração não foi removido antes do deploy"
elif [ -e "$ORAKEL_DIR/releases/.$sha.tmp" ]; then
  fail "SHA válido: sobrou a pasta temporária"
else
  ok "SHA válido: baixa, extrai e executa o deploy.sh da imagem"
fi
teardown

# Imagem anterior ao deploy automático (sem deploy/deploy.sh): falha sem deixar versão.
setup
FAKE_IMAGE="$work/image"
mkdir -p "$FAKE_IMAGE/repo/infra/vps"
echo 'name: orakel' >"$FAKE_IMAGE/repo/infra/vps/compose.yaml"
if SSH_ORIGINAL_COMMAND="$sha" sh "$bootstrap" >/dev/null 2>"$work/err"; then
  fail "imagem sem deploy.sh: aceita"
elif [ -e "$ORAKEL_DIR/releases/$sha" ] || [ -e "$ORAKEL_DIR/releases/.$sha.tmp" ]; then
  fail "imagem sem deploy.sh: deixou a pasta da versão"
elif [ "$(tail -n 1 "$FAKE_LOG")" != "rm -f orakel-deploy-extract-$sha" ]; then
  fail "imagem sem deploy.sh: o container de extração ficou"
else
  ok "imagem sem deploy.sh: recusada, sem sobras"
fi
teardown

finish
