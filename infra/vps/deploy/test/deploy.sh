#!/bin/sh
# Teste do deploy.sh com o docker falso: o .env é gerado do production.env decifrado da versão e
# só muda depois de o compose validar, as imagens baixarem e o ambiente de cada serviço do
# backoffice passar no check-env contra ele, nenhum valor decifrado vai para a saída, o `up` recebe só os
# serviços já instalados (o build-runner numa segunda fase), a sonda e a janela conferem a saúde
# entre as fases, uma falha devolve a versão anterior pelo compose.yaml da raiz, e o compose.yaml
# da raiz só muda depois de tudo passar. Roda no job `infra` do CI e localmente com
# `infra/vps/deploy/test/deploy.sh`.
set -eu
dir="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib.sh
. "$dir/lib.sh"

sha=0123456789abcdef0123456789abcdef01234567
old=fedcba9876543210fedcba9876543210fedcba98
# Valor do production.env falso que nunca pode aparecer na saída do deploy.sh.
sentinel=sentinela-941-nao-pode-vazar
sops_image='ghcr.io/getsops/sops:v3.13.3@sha256:857f5a151ac0b2bfc55c1e4e5581d66fb8e268e4d106b38e74191f3bac9d58ea'
runs=0

# Versão extraída (releases/<sha>/ com o deploy.sh real) e o .env/compose.yaml da instalação.
install() {
  setup
  release="$ORAKEL_DIR/releases/$sha"
  mkdir -p "$release/deploy"
  cp "$dir/../deploy.sh" "$release/deploy/deploy.sh"
  echo '# compose da versão nova' >"$release/compose.yaml"
  echo 'ACCESS_AUD=ENC[AES256_GCM,data:cifrado]' >"$release/production.env"
  echo 'AGE-SECRET-KEY-FALSA' >"$ORAKEL_DIR/age.key"
  # O que o sops falso decifra (sem quebra de linha no fim, como pode sair do sops) e o .env
  # esperado depois do deploy.
  printf 'POSTGRES_USER=orakel\nPOSTGRES_PASSWORD=nova\nACCESS_AUD=%s' "$sentinel" >"$work/plain"
  { cat "$work/plain" && printf '\nBACKOFFICE_TAG=%s\n' "$sha"; } >"$work/env.new"
  echo '# compose da versão antiga' >"$ORAKEL_DIR/compose.yaml"
  printf 'POSTGRES_USER=orakel\nBACKOFFICE_TAG=%s\nACCESS_AUD=valor-secreto\n' "$old" >"$ORAKEL_DIR/.env"
  chmod 600 "$ORAKEL_DIR/.env"
  cp "$ORAKEL_DIR/.env" "$work/env.old"
  FAKE_SERVICES="postgres backoffice-migrate backoffice-web backoffice-worker cloudflared"
  FAKE_CONFIG_RC=0
  FAKE_UP_FAIL=""
  FAKE_CHECK_FAIL=""
  FAKE_CHECK_RC=1
  FAKE_PROBE_RC=0
  FAKE_AFTER=""
  FAKE_PLAIN="$work/plain"
  FAKE_SOPS_RC=0
  # Registro diferente do padrão do compose: prova que o nome vem do compose resolvido.
  FAKE_INFRA_IMAGE=registro.teste/orakel/infra-runner
  FAKE_PULL_FAIL=""
  # Redes que já existem no host: nenhuma, como na VPS antes da correção do platform#976.
  FAKE_NETWORKS=""
  FAKE_NETWORK_CREATE_RC=0
  export FAKE_SERVICES FAKE_CONFIG_RC FAKE_UP_FAIL FAKE_CHECK_FAIL FAKE_CHECK_RC FAKE_PROBE_RC FAKE_AFTER \
    FAKE_PLAIN FAKE_SOPS_RC FAKE_INFRA_IMAGE FAKE_PULL_FAIL FAKE_NETWORKS FAKE_NETWORK_CREATE_RC
  cp "$ORAKEL_DIR/compose.yaml" "$work/compose.old"
}

# Toda execução confere que o sentinela não saiu em stdout nem stderr e que não sobrou temporário
# no $ORAKEL_DIR, qualquer que seja o desfecho.
run() {
  rc=0
  sh "$release/deploy/deploy.sh" "$sha" >"$work/out" 2>"$work/err" || rc=$?
  runs=$((runs + 1))
  if grep -q "$sentinel" "$work/out" "$work/err"; then
    fail "sentinela na saída (código $rc): $(cat "$work/out" "$work/err")"
  fi
  if [ -n "$(find "$ORAKEL_DIR" -maxdepth 1 -name '*.tmp.*')" ]; then
    fail "temporário em $ORAKEL_DIR depois do deploy (código $rc): $(ls -a "$ORAKEL_DIR")"
  fi
  return "$rc"
}

code=0
run_code() {
  code=0
  run || code=$?
}

# Nada trocado: .env e compose.yaml da raiz como estavam, nenhum `up`.
untouched() {
  env_untouched && cmp -s "$ORAKEL_DIR/compose.yaml" "$work/compose.old" && ! grep -q ' up ' "$FAKE_LOG"
}

env_untouched() {
  cmp -s "$ORAKEL_DIR/.env" "$work/env.old"
}

probe=' run --rm --no-deps --no-TTY backoffice-worker node src/bin/probe.ts'

# Linha do FAKE_LOG da primeira chamada que casa com o padrão ($1).
line_of() {
  grep -n -- "$1" "$FAKE_LOG" | head -n 1 | cut -d: -f1
}

# O config e cada check-env usaram o candidato (o .env esperado da versão), com o .env da raiz
# ainda o anterior, e nenhuma chamada do compose recebeu BACKOFFICE_TAG pelo ambiente. Ecoa o
# problema, ou nada.
checked_candidate() {
  grep -n -e ' config --quiet' -e 'check-env' "$FAKE_LOG" | cut -d: -f1 >"$work/checked"
  [ -s "$work/checked" ] || echo "sem config nem check-env"
  while read -r n; do
    if ! sed -n "${n}p" "$FAKE_LOG" | grep -q -- "--env-file $ORAKEL_DIR/.env.tmp."; then
      echo "linha $n sem o --env-file do candidato: $(sed -n "${n}p" "$FAKE_LOG")"
    elif ! cmp -s "$FAKE_LOG.env.$n" "$work/env.new"; then
      echo "linha $n com outro .env: $(cat "$FAKE_LOG.env.$n" 2>/dev/null)"
    elif ! cmp -s "$FAKE_LOG.root.$n" "$work/env.old"; then
      echo "linha $n com o .env da raiz já trocado"
    fi
  done <"$work/checked"
  [ ! -f "$FAKE_LOG.tagenv" ] || echo "BACKOFFICE_TAG no ambiente do compose"
}

# Revertida (4): o .env de volta ao anterior inteiro (valores e tag), o compose.yaml da raiz
# ainda o antigo, a volta pelo compose.yaml da raiz, a mensagem com as duas versões e o motivo
# ($1), a versão nova sem nova tentativa e nada de down, volume ou comando no Postgres. Ecoa o
# problema, ou nada.
reverted() {
  if [ "$code" != 4 ]; then
    echo "código $code, esperado 4: $(cat "$work/err")"
  elif ! env_untouched || [ -z "$(find "$ORAKEL_DIR/.env" -perm 600)" ]; then
    echo "o .env não voltou ao anterior, com o modo 600: $(cat "$ORAKEL_DIR/.env")"
  elif ! cmp -s "$ORAKEL_DIR/compose.yaml" "$work/compose.old"; then
    echo "trocou o compose.yaml da raiz"
  elif ! grep -q -- "--file $ORAKEL_DIR/compose.yaml --profile production up --detach --wait --wait-timeout " "$FAKE_LOG"; then
    echo "sem o up com o compose.yaml da raiz: $(cat "$FAKE_LOG")"
  elif ! grep -q "revertida: $sha → $old; motivo: $1" "$work/err"; then
    echo "mensagem sem as versões ou o motivo: $(cat "$work/err")"
  elif [ "$(grep -F "$release/compose.yaml" "$FAKE_LOG" | grep -c ' up ')" -gt 2 ]; then
    echo "a versão nova subiu mais vezes que as fases: $(cat "$FAKE_LOG")"
  elif [ "$(grep -c -- "$probe" "$FAKE_LOG")" -gt 1 ]; then
    echo "a sonda rodou mais de uma vez"
  elif ! safe; then
    echo "a volta rodou down, volume ou comando no Postgres: $(cat "$FAKE_LOG")"
  fi
}

# Nada de down, rm de volume, exec ou run no Postgres (o `-v` da decifragem é bind mount, não
# volume).
safe() {
  ! grep -v "^run --rm .* $sops_image decrypt " "$FAKE_LOG" |
    grep -E -e ' (down|exec|volume)( |$)' -e '--volumes' -e ' -v( |$)' -e ' run .* postgres( |$)' -e 'psql|pg_'
}

# Sucesso.
install
if ! run; then
  fail "sucesso: falhou: $(cat "$work/err")"
elif ! cmp -s "$ORAKEL_DIR/.env" "$work/env.new"; then
  fail "sucesso: o .env não é o production.env decifrado com BACKOFFICE_TAG=$sha: $(cat "$ORAKEL_DIR/.env")"
elif [ -z "$(find "$ORAKEL_DIR/.env" -perm 600)" ]; then
  fail "sucesso: o .env não tem o modo 600"
elif ! grep -qx -- "run --rm -v $ORAKEL_DIR/age.key:/age.key:ro -e SOPS_AGE_KEY_FILE=/age.key -v $release/production.env:/production.env:ro $sops_image decrypt --input-type dotenv --output-type dotenv /production.env" "$FAKE_LOG"; then
  fail "sucesso: sem a decifragem com a imagem presa e a chave só para leitura: $(cat "$FAKE_LOG")"
elif [ "$(line_of '^run ')" -gt "$(line_of ' config ')" ]; then
  fail "sucesso: o compose validou antes da decifragem: $(cat "$FAKE_LOG")"
elif problem="$(checked_candidate)" && [ -n "$problem" ]; then
  fail "sucesso: conferência fora do candidato: $problem"
elif [ "$(line_of ' up ')" -lt "$(grep -n 'check-env' "$FAKE_LOG" | tail -n 1 | cut -d: -f1)" ] ||
  ! cmp -s "$FAKE_LOG.root.$(line_of ' up ')" "$work/env.new"; then
  fail "sucesso: o up não veio depois da troca do .env"
elif ! grep -q -- "--project-name orakel --project-directory $ORAKEL_DIR --env-file $ORAKEL_DIR/.env --file $release/compose.yaml --profile production up --detach --wait --wait-timeout 80 backoffice-migrate backoffice-web backoffice-worker cloudflared postgres$" "$FAKE_LOG"; then
  fail "sucesso: up sem os serviços instalados: $(cat "$FAKE_LOG")"
elif [ "$(grep -c ' up ' "$FAKE_LOG")" != 1 ]; then
  fail "sucesso: sem build-runner, mais de um up: $(cat "$FAKE_LOG")"
elif grep -q -e '^pull ' -e ' config build-runner' "$FAKE_LOG"; then
  fail "sucesso: sem build-runner, procurou ou baixou a infra-runner: $(cat "$FAKE_LOG")"
elif ! grep -q -- "file $release/compose.yaml --profile production$probe$" "$FAKE_LOG" ||
  [ "$(grep -n -- "$probe" "$FAKE_LOG" | cut -d: -f1)" -lt "$(grep -n ' up ' "$FAKE_LOG" | cut -d: -f1)" ]; then
  fail "sucesso: sem a sonda da versão nova depois do up: $(cat "$FAKE_LOG")"
elif ! grep -qx 'sleep 60' "$FAKE_LOG" || [ "$(grep -c '^inspect ' "$FAKE_LOG")" != 2 ]; then
  fail "sucesso: sem a janela de 60 s com os dois retratos: $(cat "$FAKE_LOG")"
elif ! safe; then
  fail "sucesso: rodou down, volume ou comando no Postgres"
elif [ "$(cat "$ORAKEL_DIR/compose.yaml")" != '# compose da versão nova' ]; then
  fail "sucesso: o compose.yaml da raiz não é o da versão"
elif [ -n "$(find "$ORAKEL_DIR" -maxdepth 1 -name '*.tmp.*')" ]; then
  fail "sucesso: sobraram arquivos temporários"
else
  ok "sucesso: .env gerado do production.env, up dos serviços instalados e compose da raiz atualizado"
fi
teardown

# Rede sem serviço (platform#976): o Compose não cria a orakel-publish, e o build-runner cria nela
# os containers efêmeros. Faltando, o deploy a cria com os rótulos do Compose, depois da
# conferência e antes da troca do .env e do primeiro up.
publish_create='network create --label com.docker.compose.project=orakel --label com.docker.compose.network=publish orakel-publish'
install
if ! run; then
  fail "rede ausente: falhou: $(cat "$work/err")"
elif ! grep -qx -- "$publish_create" "$FAKE_LOG"; then
  fail "rede ausente: sem o create com os rótulos do Compose: $(cat "$FAKE_LOG")"
elif [ "$(grep -c '^network create ' "$FAKE_LOG")" != 1 ]; then
  fail "rede ausente: mais de um create: $(cat "$FAKE_LOG")"
elif [ "$(line_of "^$publish_create$")" -lt "$(grep -n 'check-env' "$FAKE_LOG" | tail -n 1 | cut -d: -f1)" ] ||
  [ "$(line_of "^$publish_create$")" -gt "$(line_of ' up ')" ] ||
  ! cmp -s "$FAKE_LOG.root.$(line_of ' up ')" "$work/env.new"; then
  fail "rede ausente: fora de ordem (conferência, rede, up): $(cat "$FAKE_LOG")"
else
  ok "rede ausente: orakel-publish criada com os rótulos do Compose antes do primeiro up"
fi
teardown

# Rede já existente (a criada à mão pelo contorno, com os mesmos rótulos): nem cria nem remove.
install
FAKE_NETWORKS="orakel-publish"
if ! run; then
  fail "rede existente: falhou: $(cat "$work/err")"
elif ! grep -qx 'network inspect orakel-publish' "$FAKE_LOG"; then
  fail "rede existente: não conferiu a rede: $(cat "$FAKE_LOG")"
elif grep -q -e '^network create ' -e '^network rm ' "$FAKE_LOG"; then
  fail "rede existente: criou ou removeu a rede: $(cat "$FAKE_LOG")"
else
  ok "rede existente: conferida, sem criar nem remover"
fi
teardown

# Create que falha: outra falha (1), com a rede na mensagem e nada trocado.
install
FAKE_NETWORK_CREATE_RC=1
run_code
if [ "$code" != 1 ]; then
  fail "rede sem create: código $code, esperado 1: $(cat "$work/err")"
elif ! untouched; then
  fail "rede sem create: trocou o .env, o compose.yaml da raiz ou subiu serviço: $(cat "$FAKE_LOG")"
elif ! grep -q 'deploy: não consegui criar a rede orakel-publish' "$work/err"; then
  fail "rede sem create: mensagem sem a rede: $(cat "$work/err")"
else
  ok "rede sem create: falha que nomeia a rede, sem trocar nada"
fi
teardown

# `deploy.sh networks <projeto>` (o rehearse.sh): só o passo de redes, com o rótulo do projeto
# pedido, sem .env, decifragem nem compose; projeto inválido é recusado.
install
rc=0
sh "$release/deploy/deploy.sh" networks orakel-rehearse >"$work/out" 2>"$work/err" || rc=$?
if [ "$rc" != 0 ]; then
  fail "networks: código $rc: $(cat "$work/err")"
elif [ "$(grep -v '^network ' "$FAKE_LOG")" != "" ]; then
  fail "networks: chamou mais que o docker network: $(cat "$FAKE_LOG")"
elif ! grep -qx 'network create --label com.docker.compose.project=orakel-rehearse --label com.docker.compose.network=publish orakel-publish' "$FAKE_LOG"; then
  fail "networks: sem o create com o projeto pedido: $(cat "$FAKE_LOG")"
elif sh "$release/deploy/deploy.sh" networks 'Orakel x' >/dev/null 2>&1 ||
  sh "$release/deploy/deploy.sh" networks >/dev/null 2>&1; then
  fail "networks: aceitou projeto inválido ou ausente"
else
  ok "networks: só o passo de redes, no projeto pedido"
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
  [ "$(sed -n 1p "$ups")" != "up --detach --wait --wait-timeout 80 backoffice-web postgres" ] ||
  [ "$(sed -n 2p "$ups")" != "up --detach --wait build-runner docker-socket-proxy" ] ||
  [ "$(wc -l <"$ups" | tr -d ' ')" != 2 ]; then
  fail "build-runner instalado: fases erradas: $(cat "$FAKE_LOG")"
elif grep -q -- "$probe" "$FAKE_LOG"; then
  fail "build-runner instalado: sonda sem o backoffice-worker instalado"
elif [ "$(grep -n 'sleep 60' "$FAKE_LOG" | cut -d: -f1)" -gt "$(grep -n ' up .*build-runner' "$FAKE_LOG" | cut -d: -f1)" ]; then
  fail "build-runner instalado: a janela não ficou antes da fase b: $(cat "$FAKE_LOG")"
else
  ok "build-runner instalado: Backoffice primeiro, build-runner e proxy depois"
fi
teardown

# infra-runner com o build-runner instalado: o nome do compose da versão resolvido com o
# candidato, a tag do SHA, baixada depois das imagens dos serviços e antes da conferência e da
# troca do .env.
install
FAKE_SERVICES="postgres backoffice-web build-runner docker-socket-proxy"
infra_pull="pull --quiet $FAKE_INFRA_IMAGE:$sha"
if ! run; then
  fail "infra-runner: falhou: $(cat "$work/err")"
elif ! grep -qx -- "$infra_pull" "$FAKE_LOG"; then
  fail "infra-runner: sem o pull de $FAKE_INFRA_IMAGE:$sha: $(cat "$FAKE_LOG")"
elif ! cmp -s "$FAKE_LOG.env.$(line_of ' config build-runner')" "$work/env.new"; then
  fail "infra-runner: o nome não veio do compose com o candidato: $(cat "$FAKE_LOG")"
elif [ "$(line_of "^$infra_pull$")" -lt "$(line_of ' pull --quiet ')" ] ||
  [ "$(line_of "^$infra_pull$")" -gt "$(line_of 'check-env')" ] ||
  [ "$(line_of "^$infra_pull$")" -gt "$(line_of ' up ')" ]; then
  fail "infra-runner: fora de ordem (pull dos serviços, infra-runner, conferência, up): $(cat "$FAKE_LOG")"
else
  ok "infra-runner: baixada do compose da versão, com a tag do SHA, antes da conferência e da troca"
fi
teardown

# infra-runner que não baixa: outra falha (1), nada trocado, a imagem nomeada na mensagem.
install
FAKE_SERVICES="postgres backoffice-web build-runner docker-socket-proxy"
FAKE_PULL_FAIL="*infra-runner*"
run_code
if [ "$code" != 1 ]; then
  fail "infra-runner sem pull: código $code, esperado 1: $(cat "$work/err")"
elif ! untouched; then
  fail "infra-runner sem pull: trocou o .env, o compose.yaml da raiz ou subiu serviço: $(cat "$FAKE_LOG")"
elif ! grep -q "deploy: não consegui baixar $FAKE_INFRA_IMAGE:$sha" "$work/err"; then
  fail "infra-runner sem pull: mensagem sem a imagem: $(cat "$work/err")"
elif grep -q 'check-env' "$FAKE_LOG"; then
  fail "infra-runner sem pull: seguiu para a conferência: $(cat "$FAKE_LOG")"
else
  ok "infra-runner sem pull: falha que nomeia a imagem, sem trocar nada"
fi
teardown

# Conferência do ambiente: com a imagem e o compose da versão nova, só para os serviços instalados
# que usam a imagem backoffice, antes de gravar a tag.
install
FAKE_SERVICES="postgres backoffice-migrate backoffice-web backoffice-worker build-runner docker-socket-proxy cloudflared"
checks="$work/checks"
if ! run; then
  fail "conferência: falhou: $(cat "$work/err")"
elif ! grep -o "file $release/compose.yaml --profile production run --rm --no-deps --no-TTY .*check-env.*" "$FAKE_LOG" >"$checks" ||
  [ "$(sed 's/.* --no-TTY //' "$checks")" != "$(printf '%s node src/bin/check-env.ts %s\n' backoffice-migrate backoffice-migrate backoffice-web backoffice-web backoffice-worker backoffice-worker build-runner build-runner)" ]; then
  fail "conferência: serviços ou comando errados: $(cat "$FAKE_LOG")"
elif [ "$(grep -n ' run .*check-env' "$FAKE_LOG" | tail -1 | cut -d: -f1)" -gt "$(grep -n ' up ' "$FAKE_LOG" | head -1 | cut -d: -f1)" ] ||
  [ "$(grep -n ' pull ' "$FAKE_LOG" | head -1 | cut -d: -f1)" -gt "$(grep -n ' run ' "$FAKE_LOG" | head -1 | cut -d: -f1)" ]; then
  fail "conferência: fora de ordem (pull, conferência, up): $(cat "$FAKE_LOG")"
else
  ok "conferência: só os serviços do backoffice instalados, depois do pull e antes do up"
fi
teardown

# Conferência com variável ausente: barrada (3), nada trocado, a variável nomeada sem valores do
# .env, e sem nova tentativa.
install
FAKE_CHECK_FAIL="backoffice-web"
run_code
if [ "$code" != 3 ]; then
  fail "variável ausente: código $code, esperado 3: $(cat "$work/err")"
elif ! untouched; then
  fail "variável ausente: trocou o .env, o compose.yaml da raiz ou subiu serviços"
elif ! grep -q -- '- NOVA_BACKOFFICE_WEB: obrigatória' "$work/err" || ! grep -q 'barrada: .*backoffice-web' "$work/err"; then
  fail "variável ausente: sem o nome da variável ou do serviço: $(cat "$work/err")"
elif grep -q -e valor-secreto -e nova -e "$old" "$work/err" "$work/out"; then
  fail "variável ausente: a saída mostra valores do .env"
elif [ "$(grep -c ' run ' "$FAKE_LOG")" != 3 ]; then
  fail "variável ausente: conferências repetidas ou faltando: $(cat "$FAKE_LOG")"
else
  ok "variável ausente: barrada com o nome, sem valores e sem troca"
fi
teardown

# Mais de um serviço com variável ausente: confere todos e nomeia as variáveis de cada um.
install
FAKE_CHECK_FAIL="backoffice-migrate backoffice-worker"
run_code
if [ "$code" != 3 ]; then
  fail "vários serviços: código $code, esperado 3"
elif ! grep -q -- '- NOVA_BACKOFFICE_MIGRATE:' "$work/err" || ! grep -q -- '- NOVA_BACKOFFICE_WORKER:' "$work/err"; then
  fail "vários serviços: faltou nomear alguma variável: $(cat "$work/err")"
elif ! untouched; then
  fail "vários serviços: trocou alguma coisa"
else
  ok "vários serviços: todas as variáveis nomeadas e barrada"
fi
teardown

# check-env chamado errado (código 2): outra falha (1), não barrada, e nada trocado.
install
FAKE_CHECK_FAIL="backoffice-worker"
FAKE_CHECK_RC=2
run_code
if [ "$code" != 1 ]; then
  fail "conferência com código 2: código $code, esperado 1"
elif ! untouched; then
  fail "conferência com código 2: trocou alguma coisa"
else
  ok "conferência com código 2: outra falha, sem troca"
fi
teardown

# Sem production.env na versão, sem a chave ou com a decifragem falhando: barrada (3), sem compose
# e nada trocado.
for case in arquivo chave sops; do
  install
  case "$case" in
    arquivo) rm "$release/production.env" ;;
    chave) rm "$ORAKEL_DIR/age.key" ;;
    sops) FAKE_SOPS_RC=128 ;;
  esac
  run_code
  if [ "$code" != 3 ]; then
    fail "decifragem ($case): código $code, esperado 3: $(cat "$work/err")"
  elif ! untouched; then
    fail "decifragem ($case): trocou o .env, o compose.yaml da raiz ou subiu serviços"
  elif grep -q '^compose ' "$FAKE_LOG"; then
    fail "decifragem ($case): chamou o compose: $(cat "$FAKE_LOG")"
  elif ! grep -q 'barrada: .*production.env\|barrada: .*age.key' "$work/err"; then
    fail "decifragem ($case): sem a mensagem: $(cat "$work/err")"
  elif [ "$case" != sops ] && grep -q '^run ' "$FAKE_LOG"; then
    fail "decifragem ($case): rodou o sops sem o arquivo ou a chave"
  else
    ok "decifragem ($case): barrada sem tocar em nada"
  fi
  teardown
done

# Compose inválido: barrada (3), nada muda e nada sobe.
install
FAKE_CONFIG_RC=1
run_code
if [ "$code" != 3 ]; then
  fail "compose inválido: código $code, esperado 3"
elif ! env_untouched; then
  fail "compose inválido: o .env mudou"
elif grep -q -e ' up ' -e ' pull ' -e ' run ' "$FAKE_LOG"; then
  fail "compose inválido: chegou ao pull, à conferência ou ao up"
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

# Sonda que falha: revertida, pelo .env e pelo compose.yaml da raiz anteriores, sem janela.
install
FAKE_PROBE_RC=1
run_code
problem="$(reverted sonda)"
if [ -n "$problem" ]; then
  fail "sonda falhou: $problem"
elif grep -qx 'sleep 60' "$FAKE_LOG"; then
  fail "sonda falhou: abriu a janela depois da sonda que falhou"
else
  ok "sonda falhou: revertida à anterior, sem nova tentativa"
fi
teardown

# Janela: reinício, saída ou web unhealthy de qualquer container revertem, com o serviço no motivo.
for case in 'backoffice-worker 3 running -' 'cloudflared 0 exited -' 'backoffice-web 0 running unhealthy'; do
  install
  FAKE_AFTER="$case"
  service="${case%% *}"
  run_code
  problem="$(reverted "reinício: .*: $service")"
  if [ -n "$problem" ]; then
    fail "janela ($case): $problem"
  else
    ok "janela ($case): revertida com o serviço no motivo"
  fi
  teardown
done

# up da fase a que não fica pronto no prazo: revertida, sem sonda.
install
FAKE_UP_FAIL="*releases/$sha/compose.yaml*up --detach --wait --wait-timeout*"
run_code
problem="$(reverted up)"
if [ -n "$problem" ]; then
  fail "fase a falhou: $problem"
elif grep -q -- "$probe" "$FAKE_LOG"; then
  fail "fase a falhou: rodou a sonda"
else
  ok "fase a falhou: revertida à anterior"
fi
teardown

# up da fase b (build-runner) que falha: revertida, com as duas fases da volta.
install
FAKE_SERVICES="postgres backoffice-web backoffice-worker build-runner docker-socket-proxy"
FAKE_UP_FAIL="*releases/$sha/compose.yaml*up --detach --wait build-runner docker-socket-proxy"
run_code
problem="$(reverted "up: o build-runner")"
if [ -n "$problem" ]; then
  fail "fase b falhou: $problem"
elif ! grep -q -- "--file $ORAKEL_DIR/compose.yaml --profile production up --detach --wait --wait-timeout 80 build-runner docker-socket-proxy$" "$FAKE_LOG"; then
  fail "fase b falhou: a volta não subiu o build-runner anterior: $(cat "$FAKE_LOG")"
else
  ok "fase b falhou: revertida, com o build-runner anterior de volta"
fi
teardown

# A volta também falha: outra falha (1), com as duas versões na mensagem.
install
FAKE_PROBE_RC=1
FAKE_UP_FAIL="*--file $ORAKEL_DIR/compose.yaml *"
run_code
if [ "$code" != 1 ]; then
  fail "volta falhou: código $code, esperado 1"
elif ! grep -q "$sha.*$old.*também falhou" "$work/err"; then
  fail "volta falhou: sem as duas versões: $(cat "$work/err")"
elif ! safe; then
  fail "volta falhou: rodou down, volume ou comando no Postgres"
else
  ok "volta falhou: outra falha com as duas versões"
fi
teardown

# Re-run da versão que já estava no ar: sem anterior para voltar, outra falha (1).
install
printf 'POSTGRES_USER=orakel\nBACKOFFICE_TAG=%s\n' "$sha" >"$ORAKEL_DIR/.env"
FAKE_PROBE_RC=1
run_code
if [ "$code" != 1 ] || ! grep -q 'não há versão anterior' "$work/err"; then
  fail "sem anterior: código $code: $(cat "$work/err")"
elif grep -q -- "--file $ORAKEL_DIR/compose.yaml " "$FAKE_LOG"; then
  fail "sem anterior: tentou voltar"
else
  ok "sem anterior: outra falha, sem volta"
fi
teardown

# Prazos: a fase a, a sonda, a janela e a volta somam menos de 5 min.
total=0
for name in WAIT_TIMEOUT_S PROBE_TIMEOUT_S WINDOW_S; do
  value="$(sed -n "s/^$name=\([0-9][0-9]*\)$/\1/p" "$dir/../deploy.sh")"
  [ -n "$value" ] || fail "prazos: $name ausente no topo do deploy.sh"
  total=$((total + ${value:-0}))
  [ "$name" != WAIT_TIMEOUT_S ] || total=$((total + ${value:-0}))
done
if [ "$total" -ge 300 ]; then fail "prazos: pior caso de $total s, esperado abaixo de 300"; else ok "prazos: pior caso de $total s"; fi

# .env sem BACKOFFICE_TAG.
install
printf 'POSTGRES_USER=orakel\n' >"$ORAKEL_DIR/.env"
if run; then fail ".env sem BACKOFFICE_TAG: aceito"; elif grep -q '^compose ' "$FAKE_LOG"; then fail ".env sem BACKOFFICE_TAG: chamou o compose"; else ok ".env sem BACKOFFICE_TAG: recusado"; fi
teardown

# SHA inválido direto no deploy.sh.
install
if sh "$release/deploy/deploy.sh" "nao-e-sha" >/dev/null 2>&1; then fail "SHA inválido: aceito"; else ok "SHA inválido: recusado"; fi
teardown

if [ "$failures" = 0 ]; then
  ok "sentinela e temporários: $runs execuções (no ar, barrada, revertida e falha) sem o valor na saída e sem temporário"
fi

finish
