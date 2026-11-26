#!/bin/sh
# `docker` falso dos testes do deploy: grava cada chamada em FAKE_LOG e simula só o que o
# bootstrap.sh e o deploy.sh usam. `cp` copia de FAKE_IMAGE (o conteúdo da imagem); `compose`
# lê FAKE_SERVICES (saída do ps), FAKE_CONFIG_RC (o `config` de um serviço imprime o ambiente
# do build-runner com FAKE_INFRA_IMAGE) e FAKE_UP_FAIL (padrão de glob: o `up` cujos
# argumentos casam com ele sai 1); no `run` do check-env, FAKE_CHECK_FAIL (serviços com o
# ambiente inválido) e FAKE_CHECK_RC (código deles, padrão 1); no `run` da sonda, FAKE_PROBE_RC.
# O `inspect` da janela devolve um container por serviço de FAKE_SERVICES, rodando, sem reinício
# e healthy (o backoffice-migrate saiu); da segunda chamada em diante, FAKE_AFTER ("<serviço>
# <reinícios> <estado> <saúde>") troca a linha do serviço. O `run` da imagem do `sops` imprime o
# texto claro de FAKE_PLAIN, ou sai com FAKE_SOPS_RC (diferente de 0) e uma mensagem sem valores.
# Cada chamada do compose guarda o ambiente que viu (veja abaixo), para o teste conferir o .env de
# cada passo. O `pull` de topo cujos argumentos casam com FAKE_PULL_FAIL (glob) sai 1. O
# `network inspect <nome>` sai 0 só com o nome em FAKE_NETWORKS (separados por espaço); o
# `network create` sai com FAKE_NETWORK_CREATE_RC (padrão 0).
set -eu
echo "$*" >>"$FAKE_LOG"
case "$1" in
  pull)
    if [ -n "${FAKE_PULL_FAIL:-}" ]; then
      # shellcheck disable=SC2254 # o padrão é de glob de propósito
      case "$*" in $FAKE_PULL_FAIL) echo 'denied: requested access to the resource is denied' >&2 && exit 1 ;; esac
    fi
    exit 0
    ;;
  create | rm) exit 0 ;;
  network)
    case "$2" in
      inspect)
        case " ${FAKE_NETWORKS:-} " in
          *" $3 "*) exit 0 ;;
        esac
        echo "Error response from daemon: network $3 not found" >&2
        exit 1
        ;;
      create)
        [ "${FAKE_NETWORK_CREATE_RC:-0}" = 0 ] || echo 'Error response from daemon: falha simulada' >&2
        exit "${FAKE_NETWORK_CREATE_RC:-0}"
        ;;
    esac
    exit 2
    ;;
  run)
    # docker run --rm -v <chave>:/age.key:ro ... -v <arquivo>:/production.env:ro <imagem> decrypt ...
    if [ "${FAKE_SOPS_RC:-0}" != 0 ]; then
      echo 'Failed to get the data key required to decrypt the SOPS file.' >&2
      exit "$FAKE_SOPS_RC"
    fi
    cat "$FAKE_PLAIN"
    ;;
  cp)
    # docker cp --quiet <ctr>:/repo/infra/vps <destino>
    src="${3#*:}"
    [ -d "$FAKE_IMAGE$src" ] || exit 1
    cp -R "$FAKE_IMAGE$src" "$4"
    ;;
  inspect)
    calls="$FAKE_LOG.inspect"
    echo x >>"$calls"
    # shellcheck disable=SC2086 # um serviço por palavra
    for service in ${FAKE_SERVICES:-}; do
      line="$service 0 running healthy"
      [ "$service" != backoffice-migrate ] || line="$service 0 exited -"
      if [ "$(wc -l <"$calls")" -gt 1 ] && [ "${FAKE_AFTER:-}" != "" ] && [ "${FAKE_AFTER%% *}" = "$service" ]; then
        line="$FAKE_AFTER"
      fi
      echo "$line"
    done
    ;;
  compose)
    # Ambiente de cada chamada, pela linha dela no FAKE_LOG: o --env-file (FAKE_LOG.env.<n>), o
    # .env da raiz naquele momento (FAKE_LOG.root.<n>) e um BACKOFFICE_TAG vindo do ambiente do
    # processo (FAKE_LOG.tagenv), que o deploy não deve usar.
    n="$(wc -l <"$FAKE_LOG" | tr -d ' ')"
    [ ! -f "$ORAKEL_DIR/.env" ] || cp "$ORAKEL_DIR/.env" "$FAKE_LOG.root.$n"
    [ -z "${BACKOFFICE_TAG:-}" ] || echo "$n" >>"$FAKE_LOG.tagenv"
    previous=""
    for arg in "$@"; do
      [ "$previous" != --env-file ] || cp "$arg" "$FAKE_LOG.env.$n"
      previous="$arg"
    done
    for arg in "$@"; do
      case "$arg" in
        config)
          case "$*" in
            *' config build-runner') printf 'services:\n  build-runner:\n    environment:\n      INFRA_RUNNER_IMAGE: %s\n' "${FAKE_INFRA_IMAGE:-}" ;;
          esac
          exit "${FAKE_CONFIG_RC:-0}"
          ;;
        ps)
          # shellcheck disable=SC2086 # um serviço por palavra
          case "$*" in
            *--format*) [ -z "${FAKE_SERVICES:-}" ] || printf '%s\n' $FAKE_SERVICES ;;
            *--quiet*) [ -z "${FAKE_SERVICES:-}" ] || printf 'id-%s\n' $FAKE_SERVICES ;;
          esac
          exit 0
          ;;
        pull) exit 0 ;;
        run)
          case "$*" in
            *src/bin/probe.ts) exit "${FAKE_PROBE_RC:-0}" ;;
          esac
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
        up)
          if [ -n "${FAKE_UP_FAIL:-}" ]; then
            # shellcheck disable=SC2254 # o padrão é de glob de propósito
            case "$*" in $FAKE_UP_FAIL) exit 1 ;; esac
          fi
          exit 0
          ;;
      esac
    done
    exit 2
    ;;
  *) exit 2 ;;
esac
