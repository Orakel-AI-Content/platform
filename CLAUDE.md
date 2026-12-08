# platform

Rede de 5 a 20 sites de conteúdo gerados a partir de uma única base de código, com
Backoffice próprio, geração com LLM e revisão humana. Monorepo pnpm 11 + Turborepo,
TypeScript 6 estrito, Node 24. Três planos: conteúdo (Backoffice Next.js + Postgres),
entrega (sites Astro estáticos na Cloudflare) e eventos (Worker de borda). Domínio em
pacotes agnósticos de framework, adaptador fino por framework; o que varia entre
sites é configuração.

## Comandos (na raiz)

- Instalar: `pnpm install`
- Pipeline: `pnpm build` · `pnpm lint` · `pnpm typecheck` · `pnpm test`
- Uma unidade: `pnpm turbo run <tarefa> --filter=@orakel/<nome>`
- Um teste (na pasta da unidade): `pnpm vitest run <caminho>`
- Formatar: `pnpm format`
- Ambiente local: `pnpm local:up` · `local:seed` · `local:check` · `local:publish <site>` (pede o build ao Backoffice) · `local:images` (reconstrói as imagens depois de mudar o código) · `local:load` · `local:trust` · `local:down` · `local:e2e` · `local:e2e:area <área>|smoke`
- Compose direto: `infra/local/compose.sh <args>`
- Sessão de branch em paralelo (ex.: `/execute`): `pnpm worktree new <issue> <branch>` no começo, `pnpm worktree rm <issue>` ao terminar; nunca deixe worktree para trás

## Unidades

Geradas:

- `packages/content-model` – schemas Zod de conteúdo e configuração de site
- `packages/content-client` – cliente da API de exportação: snapshot em streaming e loaders do Astro
- `packages/core` – rotas, head e JSON-LD, sitemap, RSS, robots.txt, `_redirects` e `_headers`
- `packages/tokens` – temas DTCG → variáveis CSS e fontes, contraste AA verificado no build
- `packages/elements` – Web Components do degrau 2: carrossel, menu, copiar link, compartilhar
- `packages/events` – formato versionado dos eventos, manifesto e script do navegador
- `apps/blog` – sites Astro por `SITE_ID` (estático) e visualização SSR (`/<site>/<caminho>`); exclui `worker/` do tsconfig e do ESLint
- `apps/blog/worker` – Worker de borda `/_e/*`: valida pageviews e grava no Analytics Engine
- `apps/backoffice` – Next.js: UI (layout e componentes do Ecme), API de exportação; processos worker (jobs e agregador) e build-runner (task `build`: render e publish pelo `docker-socket-proxy`)
- `apps/generator` – motor de geração: serviço HTTP interno (`node:http`), único que fala com o LLM, chamado pelo Backoffice com Bearer (ADR 0034)
- `packages/build-contract` – contrato do volume `/build` (`result.json`, `publish.json`), só Zod
- `packages/generator-contract` – contrato HTTP entre o Backoffice e o motor de geração (saúde, chamada de teste, erro), só Zod
- `packages/monitoring` – monitoramento dos processos Node do Backoffice e do motor: filtro do Sentry, webhook do Slack e sinal de vida
- `tooling/build-site` – entrypoints `render`, `publish` e `ssr` da imagem `site-builder`
- `infra/local/edge-local` – substituto local do deploy: um Worker por site, versões, rollback e `ae-sim`
- `infra/site` – raiz OpenTofu por site (estado próprio, cifrado) e módulo `infra/modules/site`: zona, DNS e e-mail (ADR 0027); embutidos na imagem `docker/infra-runner` (`plan` e `apply`)

Previstas (gere com `/scaffold` no caminho da unidade):

- `packages/ui` – ilhas React (último recurso)
- `adapters/astro` – integração Astro
- `apps/backoffice` (retomada) – módulos da L4: Conteúdo, Mídia, Revisão, Publicação e ações do Registro de instâncias (retomar, rollback)

## Regras invioláveis

- Rode `pnpm lint`, `pnpm typecheck` e `pnpm test` antes de concluir qualquer tarefa.
- Respeite as fronteiras de `.claude/rules/architecture.md`.
- Versão de dependência só no `catalog` de `pnpm-workspace.yaml`; na unidade, `catalog:`.
- Use `.env.example` como referência; nunca leia nem escreva `.env` ou `.env.local`.
- Não edite `.agents/`, `.claude/skills/` nem `skills-lock.json` (skills do orakel).
- ADR em `docs/decisions/` só quando a decisão muda contrato, segurança ou custo; as demais
  ficam na descrição do PR (ADR 0029). Mudou a estrutura → atualize `docs/architecture/overview.md`.
- Unidade nova → linha em "Unidades" acima e em `units:` de `docs/project-spec.yaml`.
- Tela do Backoffice nova ou alterada: o template Ecme (`Orakel-AI-Content/design-reference`)
  é a referência de design e de código de frontend; porte seguindo
  `apps/backoffice/docs/migration/ecme.md` (ADR 0016 da unidade).

## Produção e deploy

Nenhum merge vai sozinho para produção: a `main` acumula, e o dono dispara a entrega
(`gh workflow run deploy.yml`), que roda o E2E completo, publica as imagens e implanta
(`docs/guides/deploy.md`). O Claude Code faz o que não exige segredo, painel ou a VPS.

Pode fazer sem pedir:

- acompanhar runs do `Deploy` (`gh run list|view|watch`) e ler o log de uma falha;
- dizer por que uma versão foi barrada ou revertida e propor a correção;
- criar uma variável de ambiente no código: `apps/backoffice/src/env.ts`, `infra/vps/compose.yaml`,
  `.env.example`, `infra/vps/deploy/rehearse.env` (se for `:?`) e a tabela 9.6 do `vps-setup.md`;
- listar os nomes das variáveis do `infra/vps/production.env` e apontar as vazias, sem decifrar;
- abrir PR, inclusive o que reverte um commit.

Só quando o dono pedir, nesta conversa: `gh pr merge` na `main`, `gh workflow run deploy.yml`
(a entrega ou a reimplantação de um SHA), `gh run rerun` de um deploy e
`gh workflow disable|enable deploy.yml`.

Nunca faz, é sempre do dono:

- escrever, trocar ou decifrar valor do `infra/vps/production.env` (`sops`), ou ler o `.env` da VPS;
- criar ou rotacionar token, chave ou senha em painel (Cloudflare, GitHub, Anthropic, OpenAI,
  OpenRouter, Hostinger);
- rodar comando na VPS (`ssh orakel-vps`, `sudo`, rollback de emergência);
- mexer nos secrets do GitHub ou em chave privada (deploy, age, SSH);
- pedir, repetir ou gravar um valor secreto no chat, em issue, PR ou commit. Se um aparecer, avise
  que ele deve ser trocado.

Quando o passo é do dono, pare e entregue quatro coisas: o que fazer, onde (máquina dele, VPS ou
qual painel), o comando ou o caminho de menu pronto, e como conferir que deu certo. Não siga
adiante supondo que o passo foi feito: confira pelo que é visível (run, nomes das variáveis,
`gh secret list`) ou pergunte.

## Workflow orakel

Repositório de planejamento: `Orakel-AI-Content/workspace`
GitHub Project: `Workspace` — `https://github.com/orgs/Orakel-AI-Content/projects/2`

## Documentação (leia sob demanda)

IMPORTANT: antes de começar uma tarefa, identifique quais documentos abaixo são
relevantes e leia-os primeiro.

- `docs/architecture/overview.md` – planos, contratos, mapa das unidades, como criar uma
- `docs/conventions/coding.md` – fronteiras, erros, logs, configuração, dependências
- `docs/conventions/testing.md` – tipos de teste, cobertura, fixtures
- `docs/conventions/git.md` – branches, commits, versões do site-builder
- `docs/design/accessibility.md` – meta WCAG 2.2 AA
- `docs/domain/glossary.md` – termos do domínio
- `docs/guides/local-setup.md` – ambiente local
- `docs/guides/deploy.md` – operação do deploy do Backoffice: quem faz o quê, publicar, mudar ou criar variável de ambiente, versão barrada ou revertida, rollback e recuperação
- `docs/guides/sites.md` – operação de sites em produção, feita pelo dono no Backoffice: lançar versão do site-builder, cadastrar site, criar a infraestrutura (nameservers, zona, credencial S3), publicar, editar e voltar à publicação anterior
- `docs/guides/rotation.md` – calendário de rotação dos segredos de produção: o que trocar, até quando e por onde
- `docs/guides/vps-setup.md` – instalação do Backoffice na VPS Hostinger, feita uma vez pelo dono: VPS, Easypanel, Tunnel, Access, R2, tokens, valores cifrados e deploy automático
- `docs/guides/claude-code.md` – como o repositório usa o Claude Code
- `docs/decisions/` – por que as escolhas foram feitas
- `docs/project-spec.yaml` – todas as decisões e as unidades previstas
