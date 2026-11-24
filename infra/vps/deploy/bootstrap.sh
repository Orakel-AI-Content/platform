#!/bin/sh
# Bootstrap do deploy do Backoffice (ADR 0030): forced command da chave de deploy no
# authorized_keys do usuário de operação, com `restrict,command="<este arquivo>"`. Instalado uma
# vez na VPS; o resto do deploy vem da imagem do SHA pedido, nunca de um script local.
#
# Aceita só um SHA de commit (40 caracteres de [0-9a-f]) em SSH_ORIGINAL_COMMAND e recusa
# qualquer outra entrada antes de tocar no Docker. Com o SHA válido: baixa
# backoffice:<sha> do GHCR (login da seção 7 do runbook), copia o /repo/infra/vps/ da imagem
# para releases/<sha>/ e executa o deploy/deploy.sh dessa versão.
#
# O único objeto Docker fora do projeto Compose `orakel` é o container de extração, que nunca é
# iniciado e sai junto com o script, mesmo em falha. A VPS é compartilhada com o Easypanel.
set -eu

# Sobrescrita só para o teste (infra/vps/deploy/test/); o sshd não repassa variáveis do cliente.
ORAKEL_DIR="${ORAKEL_DIR:-/opt/orakel}"
image_repo="ghcr.io/orakel-ai-content/backoffice"

die() {
  echo "deploy: $*" >&2
  exit 1
}

sha="${SSH_ORIGINAL_COMMAND:-}"
case "$sha" in
  '' | *[!0-9a-f]*) die "pedido recusado: envie só o SHA do commit (40 caracteres de 0-9a-f)" ;;
esac
[ "${#sha}" -eq 40 ] || die "pedido recusado: envie só o SHA do commit (40 caracteres de 0-9a-f)"

image="$image_repo:$sha"
releases="$ORAKEL_DIR/releases"
release="$releases/$sha"
tmp="$releases/.$sha.tmp"
ctr="orakel-deploy-extract-$sha"

cleanup() {
  docker rm -f "$ctr" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

echo "deploy: baixando $image"
docker pull --quiet "$image" >/dev/null ||
  die "não consegui baixar $image (imagem publicada pelo images.yml? login do GHCR válido?)"

echo "deploy: extraindo infra/vps/ da imagem para $release"
mkdir -p "$releases"
cleanup
docker create --name "$ctr" "$image" >/dev/null || die "não consegui criar o container de extração"
docker cp --quiet "$ctr:/repo/infra/vps" "$tmp" || die "a imagem $image não tem /repo/infra/vps"
[ -f "$tmp/deploy/deploy.sh" ] || die "a imagem $image não tem o deploy/deploy.sh (anterior ao deploy automático)"
rm -rf "$release"
mv "$tmp" "$release"
cleanup
trap - EXIT

exec sh "$release/deploy/deploy.sh" "$sha"
