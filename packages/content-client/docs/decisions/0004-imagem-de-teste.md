# 0004 – Imagem Docker só de teste

- Status: substituído (imagem e alvo removidos, Orakel-AI-Content/workspace#99)
- Data: 2026-09-29 (substituído em 2026-11-17, #891)

> Nota de 2026-11-17 (Orakel-AI-Content/workspace#99): o `Dockerfile` do pacote e o alvo
> de teste do bake foram removidos, sem uso em nenhum grupo nem workflow. Lint, tipos e
> testes do pacote rodam só pelos comandos `pnpm`, também no CI pelo Turbo. O texto abaixo
> registra a decisão original.

Mesmo padrão do `content-model` e do `events`: `Dockerfile` com `turbo prune`, instalação e
`lint`, `typecheck` e `test`; alvo `content-client-test` no bake, fora dos grupos `images` e
`release` e fora do CI. Uso: `docker buildx bake content-client-test`.
