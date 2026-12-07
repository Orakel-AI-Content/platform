# syntax=docker/dockerfile:1
# Imagem do motor de geração (ADR 0034 da raiz), a partir de /repo/apps/generator:
#   serve       node src/bin/serve.ts                   (padrão)
#   migrate     node src/bin/migrate.ts                 (serviço one-shot generator-migrate)
#   check-env   node src/bin/check-env.ts <serviço>     (conferência do ambiente, deploy.sh)
# Mesmo molde de apps/backoffice/Dockerfile: o Node roda direto do .ts e não remove tipos dentro
# de node_modules, então a imagem mantém o layout do workspace (o @orakel/generator-contract é
# um link para /repo/packages, não uma cópia em node_modules). Sem passo de build.
# Construa pela raiz: pnpm local:images (ou docker buildx bake generator).

FROM node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS base
ENV TURBO_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

# Poda o monorepo para o motor e suas dependências de workspace.
FROM base AS prune
RUN npm install --global turbo@2.11.5
COPY . .
RUN turbo prune @orakel/generator --docker

# Dependências de produção, no layout do workspace.
# --ignore-scripts: sem .git no container, o "prepare" (lefthook) não se aplica.
# Cache mounts do pnpm comuns a todas as imagens: ver apps/backoffice/Dockerfile.
FROM base AS deps
COPY --from=prune /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=cache,id=pnpm-cache,target=/root/.cache/pnpm \
    pnpm install --frozen-lockfile --prod --ignore-scripts --store-dir /pnpm/store

FROM node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS runtime
ENV NODE_ENV=production
WORKDIR /repo
COPY --from=deps --chown=node:node /repo/ ./
COPY --from=prune --chown=node:node /repo/out/full/ ./
WORKDIR /repo/apps/generator
USER node
EXPOSE 3100
CMD ["node", "src/bin/serve.ts"]
