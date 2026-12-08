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
  unique,
  type AnyPgColumn,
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
 * Estado de uma produção em etapas (workspace#186): `queued` esperando vaga, `running` com
 * etapas em curso, e os finais `completed` e `stopped`. Os mesmos do andamento no contrato.
 */
export const PRODUCTION_STATES = ['queued', 'running', 'completed', 'stopped'] as const;
export type ProductionState = (typeof PRODUCTION_STATES)[number];

/** Por que uma produção parou: tentativas da etapa esgotadas, teto de custo ou prazo sem progresso. */
export const STOP_REASONS = ['attempts_exhausted', 'cost_ceiling', 'stalled'] as const;
export type StopReason = (typeof STOP_REASONS)[number];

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
    /**
     * A etapa de produção que pagou esta execução; nula na geração assistida. O custo de uma
     * produção é a soma das execuções das etapas dela.
     */
    stepId: bigint({ mode: 'number' }).references((): AnyPgColumn => productionSteps.id),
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

/**
 * Uma linha por produção de artigo pedida pelo Backoffice (workspace#186). `siteId` e
 * `contentId` (o conteúdo entregue) vêm do Backoffice e ficam sem chave estrangeira, como em
 * `executions`. `progressedAt` muda a cada etapa concluída, para achar a produção sem progresso.
 * Os CHECKs exigem o motivo na parada (e só nela), e o fim em todo estado final (e nunca nos outros).
 */
export const productions = generator.table(
  'productions',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    siteId: text().notNull(),
    pipeline: text().notNull(),
    /** O pedido recebido, sem o token. */
    request: jsonb().notNull(),
    state: text({ enum: PRODUCTION_STATES }).notNull(),
    stopReason: text({ enum: STOP_REASONS }),
    contentId: integer(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    progressedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    check(
      'productions_state_check',
      sql`${t.state} in ('queued', 'running', 'completed', 'stopped')`,
    ),
    check(
      'productions_stop_reason_check',
      sql`${t.stopReason} in ('attempts_exhausted', 'cost_ceiling', 'stalled')`,
    ),
    check(
      'productions_stopped_check',
      sql`(${t.state} = 'stopped') = (${t.stopReason} is not null)`,
    ),
    check(
      'productions_finished_check',
      sql`(${t.state} in ('completed', 'stopped')) = (${t.finishedAt} is not null)`,
    ),
  ],
);

/**
 * Uma linha por etapa iniciada de uma produção, única por (produção, etapa). Concluída é a que
 * tem fim e resultado (os dois juntos, pelo CHECK); a etapa em que a produção parou é a que tem
 * início e não tem fim. `attempts` conta as tentativas já feitas.
 */
export const productionSteps = generator.table(
  'production_steps',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    productionId: bigint({ mode: 'number' })
      .notNull()
      .references(() => productions.id),
    step: text().notNull(),
    result: jsonb(),
    attempts: integer().notNull().default(0),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    unique('production_steps_production_step_unique').on(t.productionId, t.step),
    check('production_steps_attempts_check', sql`${t.attempts} >= 0`),
    check(
      'production_steps_finished_check',
      sql`(${t.finishedAt} is null) = (${t.result} is null)`,
    ),
  ],
);

/** Provedores que a configuração pode gravar; os mesmos `SETTINGS_PROVIDERS` do contrato. */
export const SETTINGS_PROVIDERS = ['anthropic', 'openai', 'openrouter'] as const;

/** Provedores de imagem que a configuração pode gravar; os `IMAGE_SETTINGS_PROVIDERS` do contrato. */
export const IMAGE_SETTINGS_PROVIDERS = ['openrouter', 'google'] as const;

/**
 * A configuração do provedor de IA (workspace#200), em linha única: a chave é sempre 1, pelo
 * CHECK, e salvar é um upsert. Sem linha, valem `LLM_MODEL` e `LLM_RECIPE_MODELS`. Não há
 * histórico: `savedBy` (o e-mail vindo do Backoffice, sem chave estrangeira) e `savedAt` são os
 * da última gravação. Nunca guarda chave de provedor.
 *
 * A escolha de imagem (workspace#205) são duas colunas anuláveis, nulas ou preenchidas juntas
 * (pelo CHECK): a linha gravada antes delas, ou por um pedido sem imagem, fica com as duas nulas,
 * e vale o `IMAGE_MODEL`.
 */
export const settings = generator.table(
  'settings',
  {
    id: integer().primaryKey().default(1),
    provider: text({ enum: SETTINGS_PROVIDERS }).notNull(),
    defaultModel: text().notNull(),
    /** Mapa receita → modelo; a receita fora dele usa o padrão. */
    recipeModels: jsonb().$type<Record<string, string>>().notNull(),
    imageProvider: text({ enum: IMAGE_SETTINGS_PROVIDERS }),
    /** No formato do `IMAGE_MODEL` (`<provedor>:<modelo>`). */
    imageModel: text(),
    savedBy: text().notNull(),
    savedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    check('settings_single_row_check', sql`${t.id} = 1`),
    check('settings_provider_check', sql`${t.provider} in ('anthropic', 'openai', 'openrouter')`),
    check('settings_image_provider_check', sql`${t.imageProvider} in ('openrouter', 'google')`),
    check(
      'settings_image_pair_check',
      sql`(${t.imageProvider} is null) = (${t.imageModel} is null)`,
    ),
  ],
);
