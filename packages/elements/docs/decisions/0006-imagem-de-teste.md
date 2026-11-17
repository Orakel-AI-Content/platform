# 0006 – Imagem Docker só de teste

- Status: substituído (imagem e alvo removidos, Orakel-AI-Content/workspace#99)
- Data: 2026-09-30 (substituído em 2026-11-17, #891)

> Nota de 2026-11-17 (Orakel-AI-Content/workspace#99): o `Dockerfile` do pacote e o alvo
> de teste do bake foram removidos, sem uso em nenhum grupo nem workflow. Lint, tipos e
> testes do pacote rodam só pelos comandos `pnpm`, também no CI pelo Turbo. O texto abaixo
> registra a decisão original.

Mesmo padrão dos outros pacotes de domínio: `turbo prune`, instalação e `lint`, `typecheck` e `test` (happy-dom roda em Node, sem navegador); alvo `elements-test` fora dos grupos `images` e `release` e fora do CI. Uso: `docker buildx bake elements-test`.
