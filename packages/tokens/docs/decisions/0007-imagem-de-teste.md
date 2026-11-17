# 0007 – Imagem Docker só de teste, com o build

- Status: substituído (imagem e alvo removidos, Orakel-AI-Content/workspace#99)
- Data: 2026-09-29 (substituído em 2026-11-17, #891)

> Nota de 2026-11-17 (Orakel-AI-Content/workspace#99): o `Dockerfile` do pacote e o alvo
> de teste do bake foram removidos, sem uso em nenhum grupo nem workflow. Lint, tipos e
> testes do pacote rodam só pelos comandos `pnpm`, também no CI pelo Turbo. O texto abaixo
> registra a decisão original.

Mesmo padrão de `content-model`, `events` e `content-client`, com o `build` incluído — é a verificação principal do pacote (contraste, conjunto fixo) e, num container limpo, prova que não depende da máquina local. Alvo `tokens-test` no bake, fora dos grupos `images` e `release` e fora do CI. Uso: `docker buildx bake tokens-test`.
