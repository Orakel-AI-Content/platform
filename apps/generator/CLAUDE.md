# generator

Motor de geração (ADR 0034 da raiz): serviço HTTP próprio, o único lugar da plataforma que fala
com o LLM, chamado só pelo Backoffice pela rede interna. Processo Node rodando direto do `.ts`
(`node src/bin/serve.ts`), servidor `node:http` sem framework. Parte do monorepo — regras
gerais no `CLAUDE.md` da raiz.

## Comandos (rodar nesta pasta)

- Subir: `pnpm start` (exige `GENERATOR_SERVICE_TOKEN`; ver `.env.example` da raiz)
- Testar: `pnpm test` · lint / tipos: `pnpm lint` · `pnpm typecheck`

## Regras invioláveis

- Toda resposta, inclusive a de erro, segue o `@orakel/generator-contract`; rota nova muda o
  contrato primeiro (aditivo), com o Backoffice no mesmo PR quando ele consome.
- Só `GET /health` é público; toda outra rota passa pelo Bearer (`hasBearer`, tempo constante).
- `GENERATOR_SERVICE_TOKEN` (Backoffice → motor) nunca é o `GENERATOR_TOKEN` (motor →
  Backoffice), nem aparece em log, erro ou resposta.
- `process` só no `src/bin/`; o servidor recebe o ambiente já validado.
- Nunca importe `apps/backoffice`: o que os dois compartilham vira pacote.

## Documentação (leia sob demanda)

- `README.md` – rotas, variáveis e encerramento
- `docs/decisions/0034-motor-de-geracao-como-servico-proprio.md` (raiz) – por que é assim
- `packages/generator-contract/README.md` – os schemas
