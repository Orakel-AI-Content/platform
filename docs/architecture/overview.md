# Visão geral da arquitetura

Consulte antes de criar uma unidade, mudar um contrato entre unidades ou decidir onde
um código deve morar. Decisões e alternativas: `docs/decisions/0003` a `0005`.

## Propósito

Rede de 5 a 20 sites de conteúdo gerados a partir de **uma única base de código**
(single codebase, multi-instance). O conteúdo é gerado com LLM e revisado por uma pessoa
no Backoffice. Nada é específico de um site no código: tudo que varia entre sites
(domínio, idioma, fuso, tema, presets, variantes, flags, textos institucionais,
integrações) é **configuração** validada por `@orakel/content-model`.

## Planos

```mermaid
flowchart LR
  subgraph Conteúdo [Plano de conteúdo — VPS]
    BO[Backoffice Next.js<br/>UI · Publish API · API de exportação]
    W[backoffice-worker]
    BR[build-runner]
    IR[imagem infra-runner<br/>docker/infra-runner]
    AG[agregador<br/>job do backoffice-worker]
    GEN[motor de geração<br/>apps/generator]
    PG[(Postgres 18)]
    S3[(S3)]
    BO --- PG
    W --- PG
    AG --- PG
    GEN ---|schema generator| PG
    BO --- S3
    GEN -->|só grava media-originals/uploads/| S3
    BO -->|HTTP interno, Bearer| GEN
  end
  subgraph Entrega [Plano de entrega — Cloudflare]
    SB[imagem site-builder<br/>tooling/build-site]
    SITE[Sites estáticos<br/>apps/blog × SITE_ID]
  end
  subgraph Eventos [Plano de eventos — borda]
    EW[Worker /_e/*<br/>apps/blog/worker]
    AE[(Analytics Engine)]
    Q[[Cloudflare Queues]]
  end
  BR -->|dispara| SB
  BR -->|plan e apply da infra do site| IR
  SB -->|NDJSON em streaming| BO
  SB -->|publica| SITE
  SITE -->|eventos anônimos| EW
  EW --> AE
  EW --> Q
  Q --> AG
  AE -->|SQL| AG
```

- **Conteúdo:** o Backoffice é um monolito modular. Uma única imagem atende três
  comandos: web, `backoffice-worker` (jobs gerais e agregador, ADR 0009) e `build-runner`. É dono do schema
  `public` do Postgres e das migrações dele. O motor de geração tem schema próprio no mesmo
  Postgres (`generator`, com o controle `generator.__drizzle_migrations`) e migrações próprias
  (`apps/generator/drizzle`, `pnpm db:migrate` da unidade), sem chave estrangeira para o
  Backoffice: as duas migrações rodam em qualquer ordem (ADR 0034). A fila do motor (Graphile
  Worker, no mesmo processo do `generator`) fica no schema `generator_worker`, separada do
  `graphile_worker` do Backoffice; nela, cada etapa de uma produção de artigo é um job, na fila
  nomeada da produção, e o resultado de cada etapa fica em `generator.production_steps`.
  O motor grava as imagens que gera direto no armazenamento, só em `media-originals/uploads/`,
  com credencial própria; o registro, a ingestão e as variantes continuam no Backoffice (ADR 0036).
- **Entrega:** a imagem `site-builder` lê a API de exportação e gera o site estático de
  cada `SITE_ID`; o `wrangler.jsonc` de cada site é gerado pelo `build-site`. O SSR do
  `apps/blog` existe só para a visualização no Backoffice: a prévia, um container que o
  `build-runner` mantém na versão do motor corrente (ADR 0024). Cada build ou rollback de
  um site é uma execução (tabela `builds`), registrada desde o enfileiramento e visível no
  histórico do site; a atualização de sites leva a versão do motor mais recente a todos os
  sites, um por vez, começando pelo canário. A infraestrutura de cada site é criada pelo
  `build-runner` em duas tasks, na fila `infra:<site>`: `infra-plan` grava o resumo e espera a
  confirmação; `infra-apply` aplica o plano salvo, etapa por etapa (tabela `infra_runs`, ADR
  0027). O driver `tofu` roda a imagem `infra-runner`; o `local` simula as etapas. A remoção é
  uma cadeia na mesma fila: o `build-runner` apaga o Worker do site, o `backoffice-worker`
  esvazia `media-<site>` e o `build-runner` aplica o plano de destruição (ADR 0028).
- **Eventos:** o Worker de borda grava eventos anônimos no Analytics Engine e na fila;
  o agregador consolida no Postgres.

## Contratos entre unidades

| Contrato                                                          | Dono                         | Consumidores                                                 |
| ----------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------ |
| Conteúdo e configuração de site (Zod, `schemaVersion`)            | `@orakel/content-model`      | backoffice, content-client, blog, build-site                 |
| API de exportação (NDJSON em streaming, uma entidade por linha)   | backoffice                   | `@orakel/content-client` (loader Astro, leitura ao vivo)     |
| Formato de eventos (payload, layout do AE, mensagem de fila)      | `@orakel/events`             | blog-worker, agregador                                       |
| Volume `/build` (`result.json`, `publish.json`, códigos de saída) | `@orakel/build-contract`     | build-site (escreve), build-runner do backoffice, edge-local |
| Volume `/infra` (`infra-plan.json`, `infra-apply.json`)           | `@orakel/build-contract`     | infra-runner (escreve), build-runner do backoffice           |
| HTTP do motor (saúde, chamada de teste, erro)                     | `@orakel/generator-contract` | generator (serve), backoffice (chama)                        |
| Variáveis CSS dos temas                                           | `@orakel/tokens`             | elements, ui, blog                                           |

Regras de evolução: aditiva dentro de uma versão; mudança incompatível cria a próxima
versão; o parse ignora campos desconhecidos. Exceção: enquanto todos os sites estiverem
na mesma versão do site-builder, a mudança incompatível é permitida sem criar a próxima
versão, desde que produtor e consumidores sejam atualizados juntos, no mesmo PR. Quando
houver sites em versões diferentes do site-builder em produção, a regra volta a exigir a
próxima versão. Versão do motor (a versão do site-builder,
`release` no código) pelo `release.yml` (`workflow_dispatch` com `version`), que publica a imagem `site-builder:X.Y.Z` e
cria a tag `site-builder-vX.Y.Z` (major = muda o schema
da API ou exige migração de configuração; ADR 0018). Quem dispara é o job `release-run` do
`build-runner`, o único processo com o PAT do GitHub, que acompanha o run até o fim (ADR 0022).
No local, o driver `local` dispensa o GitHub e etiqueta a `site-builder:local` do host como
`X.Y.Z` (ADR 0023).

## Mapa das unidades

Estado atual: a raiz, `packages/content-model`, `packages/content-client`, `packages/core`, `packages/elements`, `packages/tokens`, `packages/events`, `packages/build-contract`, `packages/generator-contract`, `packages/monitoring`, `apps/blog`, `apps/blog/worker`, `apps/backoffice`, `apps/generator`, `tooling/build-site`, `infra/local/edge-local` e `infra/site` (com o módulo `infra/modules/site`). Cada unidade é gerada com `/scaffold` (modo `unit`) e
passa a constar do `CLAUDE.md` da raiz e de `units:` em `docs/project-spec.yaml`.

| Caminho                       | Pacote                       | Camada ESLint              | Papel                                                                          |
| ----------------------------- | ---------------------------- | -------------------------- | ------------------------------------------------------------------------------ |
| `apps/blog`                   | `@orakel/blog`               | app                        | App Astro dos sites, por `SITE_ID` (estático + SSR de visualização)            |
| `apps/blog/worker`            | `@orakel/blog-worker`        | app                        | Worker de borda `/_e/*`                                                        |
| `apps/backoffice`             | `@orakel/backoffice`         | app                        | UI, Publish API, API de exportação; worker (e agregador), build-runner         |
| `apps/generator`              | `@orakel/generator`          | app                        | Motor de geração: serviço HTTP interno, único que fala com o LLM               |
| `packages/content-model`      | `@orakel/content-model`      | domain                     | Schemas Zod de conteúdo e configuração                                         |
| `packages/content-client`     | `@orakel/content-client`     | domain (`/astro`: adapter) | Cliente da API de exportação                                                   |
| `packages/core`               | `@orakel/core`               | domain                     | SEO, sitemap, RSS, robots, `_redirects`, `_headers`                            |
| `packages/tokens`             | `@orakel/tokens`             | domain                     | Temas → variáveis CSS, contraste AA                                            |
| `packages/elements`           | `@orakel/elements`           | domain                     | Web Components                                                                 |
| `packages/events`             | `@orakel/events`             | domain                     | Formato versionado dos eventos                                                 |
| `packages/build-contract`     | `@orakel/build-contract`     | domain                     | Contrato do volume `/build` do site-builder                                    |
| `packages/generator-contract` | `@orakel/generator-contract` | domain                     | Contrato HTTP entre o Backoffice e o motor de geração                          |
| `packages/monitoring`         | `@orakel/monitoring`         | domain                     | Sentry (filtro e opções), webhook do Slack e sinal de vida, nos processos Node |
| `packages/ui`                 | `@orakel/ui`                 | ui                         | Ilhas React (último recurso)                                                   |
| `adapters/astro`              | `@orakel/astro`              | adapter                    | Integração Astro                                                               |
| `tooling/build-site`          | `@orakel/build-site`         | app                        | Render e publish; base de `docker/site-builder`                                |

## Raiz do repositório

| Pasta/arquivo                                                    | Conteúdo                                                                                      |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `tooling/{tsconfig,eslint-config,prettier-config,vitest-config}` | Configurações compartilhadas                                                                  |
| `infra/vps/compose.yaml`                                         | Compose base (produção) e redes (ADR 0010)                                                    |
| `infra/vps/deploy/`                                              | Bootstrap (forced command) e deploy do Backoffice na VPS, embutidos na imagem (ADR 0030)      |
| `infra/local/`                                                   | Override local, Caddy, init, seeds e `local:*`                                                |
| `infra/site/`, `infra/modules/site/`                             | OpenTofu por site: zona, DNS e e-mail (ADR 0027)                                              |
| `docker/infra-runner/`                                           | Imagem do `plan` e do `apply` da infra de um site, com a raiz e o módulo embutidos (ADR 0027) |
| `docker/docker-bake.hcl`, `docker/bake.sh`                       | Alvos e tags das imagens                                                                      |
| `.github/workflows/`                                             | `ci`, `images`, `release`, `e2e`, `add-to-project`                                            |
| `turbo.json`, `pnpm-workspace.yaml`                              | Tarefas e catálogo de versões                                                                 |

## Como criar uma unidade

1. Rode `/scaffold` apontando para `apps/<nome>`, `packages/<nome>` ou `adapters/<nome>`.
2. O `package.json` usa o escopo `@orakel/`, dependências internas `workspace:*` e
   externas `catalog:` (adicione a versão em `pnpm-workspace.yaml` antes).
3. `tsconfig.json` estende `@orakel/tsconfig/library.json` (pacotes) ou `node.json`
   (processos Node); Astro e Next estendem também o tsconfig do framework.
4. `eslint.config.js` usa `layer('<camada>', import.meta.dirname)` de `@orakel/eslint-config`.
5. Scripts com os nomes do pipeline: `dev`, `build`, `lint`, `typecheck`, `test` e, quando
   couber, `test:contract`, `build:examples`, `test:a11y`, `test:parity`, `test:e2e`,
   `db:migrate`, `db:seed`.
6. Imagem: `Dockerfile` com `turbo prune --docker` e alvo no `docker/docker-bake.hcl`.
7. Serviço de longa duração: entra em `infra/vps/compose.yaml`.

## Requisitos não funcionais

- **Orçamento de JS** por página nos sites de exemplo, verificado no CI.
- **Paridade estático × SSR**: a visualização renderiza o mesmo HTML que o build.
- **Acessibilidade** WCAG 2.2 AA (`docs/design/accessibility.md`).
- **Testes de interface do Backoffice** (ADR 0017, ADR 0032): componente em happy-dom e E2E em
  duas camadas, telas (Next + Postgres + access-mock, sem Docker; job `e2e-telas` em todo PR e
  `pnpm local:e2e:telas <área>` no local) e pilha completa (`e2e.yml`, fora do PR). O E2E
  cobre só fluxos críticos (ADR 0019); axe, teclado, foco e tema não têm verificação
  automática (ADR 0032).
- **Privacidade**: eventos anônimos — sem cookie, sem identificador persistente, sem IP
  armazenado (LGPD).
- **Dependências**: correções de segurança em até 7 dias; críticas de Next.js ou React em
  até 48 h (Renovate).
- **Custo**: planos gratuitos/baratos da Cloudflare e uma VPS pequena.

## A definir

Ver `open_questions` em `docs/project-spec.yaml` (provedor S3 de produção, segredos de
produção, modo local do Access, entre outros).
