# generator-contract

Contrato HTTP entre o Backoffice e o motor de geração (`apps/generator`): schemas Zod da
saúde, do pedido e da resposta da chamada de teste e do erro. Servido pelo motor, consumido
pelo Backoffice. Parte do monorepo — regras gerais no `CLAUDE.md` da raiz.

## Comandos (rodar nesta pasta)

- Testar: `pnpm test` · Lint / tipos: `pnpm lint` · `pnpm typecheck`

## Regras invioláveis

- Só Zod: nenhum cliente ou servidor HTTP, nenhuma dependência de app, React, Next ou Astro.
- Mudança aditiva mantém `CONTRACT_VERSION`; incompatível sobe a versão e os dois lados
  (motor e Backoffice) mudam no mesmo PR.
- Erro sempre com um código de `ERROR_CODES`: quem chama decide pelo código, não pela mensagem.

## Documentação

- `README.md` – os schemas e quem escreve cada um
- ADR 0034 da raiz – o motor como serviço próprio
