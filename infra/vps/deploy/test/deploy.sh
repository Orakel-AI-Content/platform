#!/bin/sh
# Teste do deploy.sh com o docker falso: o .env só muda depois de o compose validar e as imagens
# baixarem, o `up` recebe só os serviços já instalados (o build-runner numa segunda fase), e o
# compose.yaml da raiz só muda depois do `up`. Roda no job `infra` do CI e localmente com
# `infra/vps/deploy/test/deploy.sh`.
set -eu
dir="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib.sh
. "$dir/lib.sh"

sha=0123456789abcdef0123456789abcdef01234567
old=fedcba9876543210fedcba9876543210fedcba98

# Versão extraída (releases/<sha>/ com o deploy.sh real) e o .env/compose.yaml da instalação.
install() {
  setup
  release="$ORAKEL_DIR/releases/$sha"
  mkdir -p "$release/deploy"
  cp "$dir/../deploy.sh" "$release/deploy/deploy.sh"
  echo '# compose da versão nova' >"$release/compose.yaml"
  echo '# compose da versão antiga' >"$ORAKEL_DIR/compose.yaml"
  printf 'POSTGRES_USER=orakel\nBACKOFFICE_TAG=%s\nACCESS_AUD=aud\n' "$old" >"$ORAKEL_DIR/.env"
  chmod 600 "$ORAKEL_DIR/.env"
  cp "$ORAKEL_DIR/.env" "$work/env.old"
  FAKE_SERVICES="postgres backoffice-migrate backoffice-web backoffice-worker cloudflared"
  FAKE_CONFIG_RC=0
  FAKE_UP_RC=0
  export FAKE_SERVICES FAKE_CONFIG_RC FAKE_UP_RC
}

run() {
  sh "$release/deploy/deploy.sh" "$sha" >"$work/out" 2>"$work/err"
}

env_untouched() {
  cmp -s "$ORAKEL_DIR/.env" "$work/env.old"
}

# Sucesso.
install
if ! run; then
  fail "sucesso: falhou: $(cat "$work/err")"
elif [ "$(grep '^BACKOFFICE_TAG=' "$ORAKEL_DIR/.env")" != "BACKOFFICE_TAG=$sha" ]; then
  fail "sucesso: BACKOFFICE_TAG não foi gravado"
elif [ "$(grep -vc '^BACKOFFICE_TAG=' "$ORAKEL_DIR/.env")" != 2 ]; then
  fail "sucesso: as outras linhas do .env mudaram"
elif [ -z "$(find "$ORAKEL_DIR/.env" -perm 600)" ]; then
  fail "sucesso: o .env perdeu o modo 600"
elif ! grep -q -- "--project-name orakel --project-directory $ORAKEL_DIR --file $release/compose.yaml --profile production up --detach --wait backoffice-migrate backoffice-web backoffice-worker cloudflared postgres$" "$FAKE_LOG"; then
  fail "sucesso: up sem os serviços instalados: $(cat "$FAKE_LOG")"
elif [ "$(grep -c ' up ' "$FAKE_LOG")" != 1 ]; then
  fail "sucesso: sem build-runner, mais de um up: $(cat "$FAKE_LOG")"
elif [ "$(cat "$ORAKEL_DIR/compose.yaml")" != '# compose da versão nova' ]; then
  fail "sucesso: o compose.yaml da raiz não é o da versão"
elif [ -n "$(find "$ORAKEL_DIR" -maxdepth 1 -name '*.tmp.*')" ]; then
  fail "sucesso: sobraram arquivos temporários"
else
  ok "sucesso: tag gravada, up dos serviços instalados e compose da raiz atualizado"
fi
teardown

# Com o build-runner instalado: duas fases, o Backoffice primeiro e o build-runner (com o proxy)
# por último, para o Backoffice não esperar o build em andamento.
install
FAKE_SERVICES="postgres backoffice-web build-runner docker-socket-proxy"
ups="$work/ups"
if ! run; then
  fail "build-runner instalado: falhou: $(cat "$work/err")"
elif ! grep -o 'up --detach --wait .*' "$FAKE_LOG" >"$ups" ||
  [ "$(sed -n 1p "$ups")" != "up --detach --wait backoffice-web postgres" ] ||
  [ "$(sed -n 2p "$ups")" != "up --detach --wait build-runner docker-socket-proxy" ] ||
  [ "$(wc -l <"$ups" | tr -d ' ')" != 2 ]; then
  fail "build-runner instalado: fases erradas: $(cat "$FAKE_LOG")"
else
  ok "build-runner instalado: Backoffice primeiro, build-runner e proxy depois"
fi
teardown

# Compose inválido: nada muda e nada sobe.
install
FAKE_CONFIG_RC=1
if run; then
  fail "compose inválido: aceito"
elif ! env_untouched; then
  fail "compose inválido: o .env mudou"
elif grep -q ' up ' "$FAKE_LOG" || grep -q ' pull ' "$FAKE_LOG"; then
  fail "compose inválido: chegou ao pull ou ao up"
else
  ok "compose inválido: falha com o .env intacto"
fi
teardown

# Projeto sem serviços (instalação não feita): falha antes de qualquer mudança.
install
FAKE_SERVICES=""
if run; then
  fail "sem serviços: aceito"
elif ! env_untouched || ! grep -q 'seção 10' "$work/err"; then
  fail "sem serviços: mudou o .env ou sem a mensagem"
else
  ok "sem serviços: falha com o .env intacto"
fi
teardown

# up falhou: o .env fica na tag nova (é o que está nos containers), o compose.yaml da raiz não.
install
FAKE_UP_RC=1
if run; then
  fail "up falhou: aceito"
elif [ "$(cat "$ORAKEL_DIR/compose.yaml")" != '# compose da versão antiga' ]; then
  fail "up falhou: trocou o compose.yaml da raiz"
else
  ok "up falhou: código diferente de zero e compose da raiz intacto"
fi
teardown

# .env sem BACKOFFICE_TAG.
install
printf 'POSTGRES_USER=orakel\n' >"$ORAKEL_DIR/.env"
if run; then fail ".env sem BACKOFFICE_TAG: aceito"; elif grep -q '^compose ' "$FAKE_LOG"; then fail ".env sem BACKOFFICE_TAG: chamou o compose"; else ok ".env sem BACKOFFICE_TAG: recusado"; fi
teardown

# SHA inválido direto no deploy.sh.
install
if sh "$release/deploy/deploy.sh" "nao-e-sha" >/dev/null 2>&1; then fail "SHA inválido: aceito"; else ok "SHA inválido: recusado"; fi
teardown

finish
