import { DatabaseError } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { createTempDatabase, migrateUpTo, type TempDatabase } from './helpers.ts';

// Migração 0001 (platform#1035): o registro passa a ser aberto antes da chamada ao modelo, como
// `running`, sem fim nem duração. As linhas da 0000 (sempre terminadas) continuam válidas.

let temp: TempDatabase;
let db: Db;
beforeEach(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
});
afterEach(async () => {
  await temp.drop();
});

const COLUMNS = `site_id, content_id, recipe_id, recipe_version, inputs, prompt, model,
  input_tokens, output_tokens, cost_usd, duration_ms, outcome, failure_reason, started_at,
  finished_at`;

/** Insere em SQL puro, para o teste valer contra a tabela de cada migração. */
async function insert(values: {
  durationMs: number | null;
  outcome: string;
  failureReason?: string;
  finishedAt: string | null;
}): Promise<void> {
  await temp.pool.query(
    `insert into generator.executions (${COLUMNS}) values
      ('exemplo-a', 7, 'example', 1, '{"mode":"generate"}', 'p', 'fixture', 10, 20, 0.0001,
       $1, $2, $3, '2026-12-01T10:00:00Z', $4)`,
    [values.durationMs, values.outcome, values.failureReason ?? null, values.finishedAt],
  );
}

async function violation(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DatabaseError && error.code === '23514') return error.constraint;
    throw error;
  }
  return undefined;
}

const finished = { durationMs: 1200, finishedAt: '2026-12-01T10:00:01.2Z' };

describe('migração 0001: registro aberto', () => {
  it('aplica sobre a 0000 com execuções já gravadas, que continuam lá', async () => {
    await migrateUpTo(db, '0000_execucoes');
    await insert({ ...finished, outcome: 'succeeded' });
    await insert({ ...finished, outcome: 'failed', failureReason: 'provider_error' });

    await migrateGenerator(db);

    const { rows } = await temp.pool.query<{ outcome: string }>(
      'select outcome from generator.executions order by id',
    );
    expect(rows.map((r) => r.outcome)).toEqual(['succeeded', 'failed']);
  });

  it('aceita running sem fim nem duração', async () => {
    await migrateGenerator(db);
    await insert({ durationMs: null, finishedAt: null, outcome: 'running' });
    const { rows } = await temp.pool.query('select 1 from generator.executions');
    expect(rows).toHaveLength(1);
  });

  it('recusa running com fim ou duração', async () => {
    await migrateGenerator(db);
    expect(await violation(insert({ ...finished, outcome: 'running' }))).toBe(
      'executions_finished_check',
    );
    expect(await violation(insert({ durationMs: 5, finishedAt: null, outcome: 'running' }))).toBe(
      'executions_finished_check',
    );
  });

  it('recusa desfecho sem fim ou sem duração', async () => {
    await migrateGenerator(db);
    for (const outcome of ['succeeded', 'failed']) {
      const failureReason = outcome === 'failed' ? 'provider_error' : undefined;
      expect(
        await violation(
          insert({ durationMs: null, finishedAt: finished.finishedAt, outcome, failureReason }),
        ),
      ).toBe('executions_finished_check');
      expect(
        await violation(insert({ durationMs: 1200, finishedAt: null, outcome, failureReason })),
      ).toBe('executions_finished_check');
    }
  });

  it('recusa motivo de falha num registro aberto', async () => {
    await migrateGenerator(db);
    expect(
      await violation(
        insert({ durationMs: null, finishedAt: null, outcome: 'running', failureReason: 'x' }),
      ),
    ).toBe('executions_failure_reason_check');
  });
});
