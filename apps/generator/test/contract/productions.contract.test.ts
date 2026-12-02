import { eq } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productionSteps, productions } from '../../src/db/schema.ts';
import { createTempDatabase, migrateUpTo, type TempDatabase } from './helpers.ts';

// Migração 0002 (platform#1063): produções em etapas e a ligação da execução com a etapa que a
// pagou. Só aditiva: as execuções já gravadas continuam lá, sem etapa.

let temp: TempDatabase;
let db: Db;
beforeEach(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
});
afterEach(async () => {
  await temp.drop();
});

/** O nome da restrição violada (check, única ou chave estrangeira), ou `undefined` se passou. */
async function violation(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const cause = error instanceof DatabaseError ? error : (error as { cause?: unknown }).cause;
    if (cause instanceof DatabaseError && ['23514', '23505', '23503'].includes(cause.code ?? '')) {
      return cause.constraint;
    }
    throw error;
  }
  return undefined;
}

const production = {
  siteId: 'exemplo-a',
  pipeline: 'example',
  request: { siteId: 'exemplo-a', pipeline: 'example' },
  state: 'running',
} satisfies typeof productions.$inferInsert;

const execution = {
  recipeId: 'example',
  recipeVersion: 1,
  inputs: { mode: 'generate' },
  model: 'fixture',
  outcome: 'succeeded',
  durationMs: 10,
  startedAt: new Date('2026-12-01T10:00:00Z'),
  finishedAt: new Date('2026-12-01T10:00:00.01Z'),
} satisfies typeof executions.$inferInsert;

async function createProduction(values: Partial<typeof productions.$inferInsert> = {}) {
  const [row] = await db
    .insert(productions)
    .values({ ...production, ...values })
    .returning();
  if (!row) throw new Error('produção não criada');
  return row;
}

async function createStep(productionId: number, step = 'outline') {
  const [row] = await db.insert(productionSteps).values({ productionId, step }).returning();
  if (!row) throw new Error('etapa não criada');
  return row;
}

describe('migração 0002: produções e etapas', () => {
  it('aplica sobre a 0001 com execuções já gravadas, que continuam lá sem etapa', async () => {
    await migrateUpTo(db, '0001_registro_aberto');
    await temp.pool.query(
      `insert into generator.executions (recipe_id, recipe_version, inputs, model, outcome,
         started_at) values ('example', 1, '{}', 'fixture', 'running', now())`,
    );

    await migrateGenerator(db);

    const { rows } = await temp.pool.query<{ outcome: string; step_id: string | null }>(
      'select outcome, step_id from generator.executions',
    );
    expect(rows).toEqual([{ outcome: 'running', step_id: null }]);
  });
});

describe('tabelas generator.productions e generator.production_steps', () => {
  beforeEach(async () => {
    await migrateGenerator(db);
  });

  it('grava a produção com datas padrão e as etapas dela, concluída com resultado', async () => {
    const created = await createProduction({ state: 'queued' });
    expect(created.createdAt).toBeInstanceOf(Date);
    expect(created.progressedAt).toBeInstanceOf(Date);
    expect(created.finishedAt).toBeNull();

    const step = await createStep(created.id);
    expect(step.attempts).toBe(0);
    await db
      .update(productionSteps)
      .set({ result: { outline: ['a'] }, attempts: 1, finishedAt: new Date() })
      .where(eq(productionSteps.id, step.id));
    await db
      .update(productions)
      .set({ state: 'completed', contentId: 42, finishedAt: new Date() })
      .where(eq(productions.id, created.id));

    expect(await db.$count(productionSteps)).toBe(1);
  });

  it('recusa etapa repetida na mesma produção e aceita a mesma etapa em outra', async () => {
    const first = await createProduction();
    const second = await createProduction();
    await createStep(first.id);

    expect(await violation(createStep(first.id))).toBe('production_steps_production_step_unique');
    expect(await violation(createStep(second.id))).toBeUndefined();
  });

  it('recusa etapa de produção inexistente', async () => {
    expect(await violation(createStep(999))).toBe(
      'production_steps_production_id_productions_id_fk',
    );
  });

  it('recusa estado ou motivo fora da lista', async () => {
    expect(await violation(createProduction({ state: 'cancelled' as 'running' }))).toBe(
      'productions_state_check',
    );
    expect(
      await violation(
        createProduction({
          state: 'stopped',
          stopReason: 'manual' as 'stalled',
          finishedAt: new Date(),
        }),
      ),
    ).toBe('productions_stop_reason_check');
  });

  it('exige o motivo na parada, e só nela', async () => {
    expect(await violation(createProduction({ state: 'stopped', finishedAt: new Date() }))).toBe(
      'productions_stopped_check',
    );
    expect(await violation(createProduction({ state: 'running', stopReason: 'stalled' }))).toBe(
      'productions_stopped_check',
    );
    expect(
      await violation(
        createProduction({ state: 'stopped', stopReason: 'cost_ceiling', finishedAt: new Date() }),
      ),
    ).toBeUndefined();
  });

  it('exige o fim nos estados finais, e só neles', async () => {
    expect(await violation(createProduction({ state: 'completed' }))).toBe(
      'productions_finished_check',
    );
    expect(await violation(createProduction({ state: 'queued', finishedAt: new Date() }))).toBe(
      'productions_finished_check',
    );
  });

  it('exige resultado e fim juntos na etapa, e tentativas não negativas', async () => {
    const created = await createProduction();
    expect(
      await violation(
        db.insert(productionSteps).values({
          productionId: created.id,
          step: 'outline',
          finishedAt: new Date(),
        }),
      ),
    ).toBe('production_steps_finished_check');
    expect(
      await violation(
        db.insert(productionSteps).values({
          productionId: created.id,
          step: 'outline',
          result: { outline: [] },
        }),
      ),
    ).toBe('production_steps_finished_check');
    expect(
      await violation(
        db.insert(productionSteps).values({ productionId: created.id, step: 'x', attempts: -1 }),
      ),
    ).toBe('production_steps_attempts_check');
  });

  it('liga a execução à etapa que a pagou, aceita sem etapa e recusa etapa inexistente', async () => {
    const step = await createStep((await createProduction()).id);

    await db.insert(executions).values([{ ...execution, stepId: step.id }, execution]);
    const rows = await db.select({ stepId: executions.stepId }).from(executions);
    expect(rows.map((r) => r.stepId).sort()).toEqual([step.id, null]);

    expect(await violation(db.insert(executions).values({ ...execution, stepId: 999 }))).toBe(
      'executions_step_id_production_steps_id_fk',
    );
  });
});
