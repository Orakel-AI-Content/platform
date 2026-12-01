import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  integer,
  jsonb,
  numeric,
  pgSchema,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

/**
 * Schema próprio do motor no Postgres compartilhado com o Backoffice (ADR 0034): toda tabela
 * do motor e o controle das migrações dele (`generator.__drizzle_migrations`) ficam aqui, nunca
 * no `public` nem no schema `drizzle` do Backoffice.
 */
export const generator = pgSchema('generator');

/** Desfecho de uma execução de receita. */
export const EXECUTION_OUTCOMES = ['succeeded', 'failed'] as const;
export type ExecutionOutcome = (typeof EXECUTION_OUTCOMES)[number];

/**
 * Uma linha por execução de receita (workspace#185), gravada pelo motor ao terminar. `siteId` e
 * `contentId` vêm do Backoffice e ficam sem chave estrangeira: o motor nunca depende do schema
 * dele, e a ordem das migrações fica livre. Prompt e tokens ficam nulos quando a falha veio
 * antes da chamada ao modelo; o custo, também quando o preço do modelo é desconhecido. Um CHECK
 * exige o motivo na falha (e só nela), para qualquer gravação.
 */
export const executions = generator.table(
  'executions',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    siteId: text(),
    contentId: integer(),
    recipeId: text().notNull(),
    recipeVersion: integer().notNull(),
    /** O pedido recebido, sem o token. */
    inputs: jsonb().notNull(),
    prompt: text(),
    model: text().notNull(),
    inputTokens: integer(),
    outputTokens: integer(),
    /** Em dólares; `numeric` para a soma exata no SQL. */
    costUsd: numeric({ precision: 12, scale: 6, mode: 'number' }),
    durationMs: integer().notNull(),
    outcome: text({ enum: EXECUTION_OUTCOMES }).notNull(),
    failureReason: text(),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    finishedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    check('executions_outcome_check', sql`${t.outcome} in ('succeeded', 'failed')`),
    check(
      'executions_failure_reason_check',
      sql`(${t.outcome} = 'failed') = (${t.failureReason} is not null)`,
    ),
  ],
);
