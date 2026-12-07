---
paths:
  - '.github/workflows/**'
---

# Workflows

- CI sem segredos de produção: só `GITHUB_TOKEN` e o token do cache remoto do Turbo (`TURBO_TOKEN` e `TURBO_REMOTE_CACHE_SIGNATURE_KEY`, ADR 0038), de um time da Vercel que só guarda o cache. Nenhum segredo de produção no GitHub. Única exceção: o `deploy.yml`, no Environment `production`, com a chave SSH de deploy restrita, o host e o `known_hosts` da VPS (ADR 0030).
- Minuto de Actions é cobrado em repositório privado (ADRs 0039 e 0041): mantenha filtros de caminho, `--affected`, `concurrency` e o cache remoto do Turbo (nada de `actions/cache` em `.turbo/cache`: ADR 0038).
- Job novo no `ci.yml` entra no `needs` do `ci-ok`, a única verificação exigida na `main`; job de segundos roda em `ubuntu-slim`.
- Jobs chamam tarefas do Turbo (`pnpm turbo run <tarefa> --affected`), nunca comandos de uma unidade específica.
- Node pelo `.nvmrc`, pnpm pelo `packageManager` (`pnpm/action-setup` sem versão).
- E2E do Backoffice só com fluxos críticos (ADR 0019), todos contra a pilha completa (`@stack`): em `e2e.yml` (disparo manual e label `e2e:completo`) e em toda entrega (`deploy.yml`), pela action `.github/actions/e2e-stack`. Não há E2E no `ci.yml`.
- O `ci.yml` roda só no PR, nunca na `main` (ADR 0041); o `CI ok` é o check exigido para o merge, e job novo precisa entrar no `needs` dele. Nada mais roda por merge: imagens, E2E completo e deploy só na entrega, disparada à mão (`deploy.yml`, ADR 0039). Não crie gatilho `push` nem `schedule` novo sem ADR.
- `add-to-project.yml` é do workflow orakel; não altere.
  Detalhes: `docs/decisions/0008-operacao.md`, `docs/decisions/0030-deploy-do-backoffice-por-push.md`, `docs/decisions/0039-entrega-por-disparo-manual.md`, `docs/decisions/0041-ci-so-no-pr-com-merge-direto.md`
