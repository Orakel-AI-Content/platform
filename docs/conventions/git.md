# Convenções de git

Consulte ao criar branch, commit, PR ou release.

## Branches e PRs

- `main` é a única branch longa, protegida por ruleset: só entra por PR, com o check `CI ok`
  verde, por squash. Ninguém tem bypass: nem o administrador faz push direto nem mescla com o
  CI vermelho. O arquivo cifrado de produção também entra por PR.
- Branch de trabalho: `<número-da-issue>-<slug-curto>` (ex.: `42-schema-bloco-faq`).
- PR pequeno e mergeável; **squash merge**. O título do PR vira o commit na `main`.
- O `CI ok` do `ci.yml` precisa estar verde no PR; o merge (`gh pr merge --squash`) é imediato
  e nada roda na `main` (ADR 0041). PR aberto antes do `CI ok` existir precisa ser atualizado
  com a `main` para ganhar o check.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/):
`<tipo>(<escopo opcional>): <descrição no imperativo, minúscula, sem ponto>`.

- Tipos: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`, `build`, `perf`.
- Escopo = nome da unidade sem `@orakel/` (ex.: `feat(content-model): adiciona bloco faq`).
- O `pre-commit` (lefthook) formata e corrige lint nos arquivos staged.

## Versões do site-builder

- O Backoffice dispara o `release.yml` (`workflow_dispatch`, input `version` = `X.Y.Z`) na
  `main`; o workflow publica a imagem `site-builder:X.Y.Z` e só depois cria a tag Git
  `site-builder-vX.Y.Z`. Ninguém cria a tag à mão, e push de tag não dispara nada
  (ADR 0018).
- **Major:** muda o schema da API ou exige migração de configuração.
- **Minor:** funcionalidades. **Patch:** correções.
- Merge na `main` não cria release. Imagens do backoffice e serviços são publicadas
  pelo `deploy.yml` a cada entrega, disparada à mão, com tag = SHA do commit.

## Workflow orakel

Issues nascem no repositório de planejamento `Orakel-AI-Content/workspace` e entram no
Project `Workspace`. `/spec` e `/execute` rodam neste repositório.
