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

/**
 * Estado de uma execução de receita: `running` enquanto a chamada ao modelo está em curso,
 * depois o desfecho. Só os desfechos (`FINISHED_OUTCOMES`) aparecem nas consultas.
 */
export const EXECUTION_OUTCOMES = ['running', 'succeeded', 'failed'] as const;
export type ExecutionOutcome = (typeof EXECUTION_OUTCOMES)[number];
export const FINISHED_OUTCOMES = ['succeeded', 'failed'] as const;
export type FinishedOutcome = (typeof FINISHED_OUTCOMES)[number];

/**
 * Uma linha por execução de receita (workspace#185). A rota a abre (`running`) antes de chamar o
 * modelo e a fecha com o desfecho (platform#1035): nenhuma chamada paga sem registro. `siteId` e
 * `contentId` vêm do Backoffice e ficam sem chave estrangeira: o motor nunca depende do schema
 * dele, e a ordem das migrações fica livre. Tokens ficam nulos quando o provedor não informa o
 * uso; o custo, também quando o preço do modelo é desconhecido. Os CHECKs exigem o motivo na
 * falha (e só nela), e duração e fim em todo desfecho (e nunca em `running`).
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
    durationMs: integer(),
    outcome: text({ enum: EXECUTION_OUTCOMES }).notNull(),
    failureReason: text(),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    check('executions_outcome_check', sql`${t.outcome} in ('running', 'succeeded', 'failed')`),
    check(
      'executions_failure_reason_check',
      sql`(${t.outcome} = 'failed') = (${t.failureReason} is not null)`,
    ),
    check(
      'executions_finished_check',
      sql`(${t.outcome} = 'running') = (${t.finishedAt} is null) and (${t.finishedAt} is null) = (${t.durationMs} is null)`,
    ),
  ],
);
