#!/bin/sh
# `docker` falso dos testes do deploy: grava cada chamada em FAKE_LOG e simula só o que o
# bootstrap.sh e o deploy.sh usam. `cp` copia de FAKE_IMAGE (o conteúdo da imagem); `compose`
# lê FAKE_SERVICES (saída do ps), FAKE_CONFIG_RC, FAKE_UP_RC e, no `run` do check-env,
# FAKE_CHECK_FAIL (serviços com o ambiente inválido) e FAKE_CHECK_RC (código deles, padrão 1).
set -eu
echo "$*" >>"$FAKE_LOG"
case "$1" in
  pull | create | rm) exit 0 ;;
  cp)
    # docker cp --quiet <ctr>:/repo/infra/vps <destino>
    src="${3#*:}"
    [ -d "$FAKE_IMAGE$src" ] || exit 1
    cp -R "$FAKE_IMAGE$src" "$4"
    ;;
  compose)
    for arg in "$@"; do
      case "$arg" in
        config) exit "${FAKE_CONFIG_RC:-0}" ;;
        ps)
          # shellcheck disable=SC2086 # um serviço por palavra
          case "$*" in
            *--format*) [ -z "${FAKE_SERVICES:-}" ] || printf '%s\n' $FAKE_SERVICES ;;
          esac
          exit 0
          ;;
        pull) exit 0 ;;
        run)
          # compose ... run --rm --no-deps --no-TTY <serviço> node src/bin/check-env.ts <serviço>
          for service in "$@"; do :; done
          case " ${FAKE_CHECK_FAIL:-} " in
            *" $service "*)
              printf 'Variáveis de %s inválidas ou ausentes:\n- NOVA_%s: obrigatória\n' \
                "$service" "$(echo "$service" | tr 'a-z-' 'A-Z_')" >&2
              exit "${FAKE_CHECK_RC:-1}"
              ;;
          esac
          exit 0
          ;;
        up) exit "${FAKE_UP_RC:-0}" ;;
      esac
    done
    exit 2
    ;;
  *) exit 2 ;;
esac
