# shellcheck shell=sh
# Funções comuns dos testes do deploy (lidas com `. "$dir/lib.sh"`).
# Cada teste roda numa pasta temporária, com o docker falso (fake-docker.sh) no PATH. Quem lê
# este arquivo define `dir` (a pasta test/).
: "${dir:?defina dir antes de ler o lib.sh}"

failures=0

setup() {
  work="$(mktemp -d)"
  mkdir -p "$work/bin" "$work/opt"
  cp "$dir/fake-docker.sh" "$work/bin/docker"
  # sleep falso: a janela do deploy.sh fica instantânea e aparece no log.
  # shellcheck disable=SC2016 # o $* e o $FAKE_LOG são do script gerado
  printf '#!/bin/sh\necho "sleep $*" >>"$FAKE_LOG"\n' >"$work/bin/sleep"
  chmod +x "$work/bin/docker" "$work/bin/sleep"
  PATH="$work/bin:$PATH"
  ORAKEL_DIR="$work/opt"
  FAKE_LOG="$work/docker.log"
  : >"$FAKE_LOG"
  export PATH ORAKEL_DIR FAKE_LOG
}

teardown() {
  rm -rf "$work"
}

ok() {
  echo "ok: $1"
}

fail() {
  echo "FALHOU: $1" >&2
  failures=$((failures + 1))
}

finish() {
  if [ "$failures" -gt 0 ]; then
    echo "$failures teste(s) falharam" >&2
    exit 1
  fi
}
