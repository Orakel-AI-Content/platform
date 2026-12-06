---
paths:
  - '.github/workflows/**'
---

# Workflows

- CI sem segredos de produção: só `GITHUB_TOKEN` e o token do cache remoto do Turbo (`TURBO_TOKEN` e `TURBO_REMOTE_CACHE_SIGNATURE_KEY`, ADR 0038), de um time da Vercel que só guarda o cache. Nenhum segredo de produção no GitHub. Única exceção: o `deploy.yml`, no Environment `production`, com a chave SSH de deploy restrita, o host e o `known_hosts` da VPS (ADR 0030).
- Repositório privado no plano Free (2.000 min/mês): mantenha filtros de caminho, `--affected`, `concurrency` e o cache remoto do Turbo (nada de `actions/cache` em `.turbo/cache`: ADR 0038).
- Jobs chamam tarefas do Turbo (`pnpm turbo run <tarefa> --affected`), nunca comandos de uma unidade específica.
- Node pelo `.nvmrc`, pnpm pelo `packageManager` (`pnpm/action-setup` sem versão).
- E2E do Backoffice só com fluxos críticos (ADR 0019): telas no job `e2e-telas` do `ci.yml`, sem Docker; pilha completa (`@stack`) só em `e2e.yml`, fora do PR e sem rodar sozinha: só disparo manual e label `e2e:completo` (ADR 0017).
- `add-to-project.yml` é do workflow orakel; não altere.
  Detalhes: `docs/decisions/0008-operacao.md`, `docs/decisions/0030-deploy-do-backoffice-por-push.md`
