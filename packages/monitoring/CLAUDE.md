# monitoring

Monitoramento dos processos Node, compartilhado pelo Backoffice e pelo motor de geração:
filtro e opções do Sentry, cliente do Incoming Webhook do Slack e sinal de vida. Parte do
monorepo — regras gerais no `CLAUDE.md` da raiz.

## Comandos (rodar nesta pasta)

- Testar: `pnpm test` · Lint / tipos: `pnpm lint` · `pnpm typecheck`

## Regras invioláveis

- Nenhuma dependência de app, React, Next ou Astro; o SDK do Sentry só em `src/sentry.ts`.
- Um subcaminho por módulo no `exports`: quem só usa Slack ou sinal de vida não carrega o Sentry.
- Nada que identifique quem fez a requisição sai para o Sentry (`scrubEvent`); a URL do
  webhook do Slack nunca aparece numa mensagem.
- Falha de Slack ou de sinal de vida volta como valor, nunca como exceção.

## Documentação

- `README.md` – os módulos e como usar
