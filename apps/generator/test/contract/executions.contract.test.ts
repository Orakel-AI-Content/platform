import { DatabaseError } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createDb, type Db } from '../../src/db/client.ts';
import { executions } from '../../src/db/schema.ts';
import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

let temp: TempDatabase;
let db: Db;
beforeAll(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
});
afterAll(async () => {
  await temp.drop();
});
beforeEach(async () => {
  await db.delete(executions);
});

const base = {
  siteId: 'exemplo-a',
  contentId: 7,
  recipeId: 'example',
  recipeVersion: 1,
  inputs: { mode: 'generate', recipeId: 'example' },
  prompt: 'Escreva um texto curto.',
  model: 'claude-test',
  inputTokens: 10,
  outputTokens: 20,
  durationMs: 1200,
  startedAt: new Date('2026-12-01T10:00:00Z'),
  finishedAt: new Date('2026-12-01T10:00:01.2Z'),
} satisfies Partial<typeof executions.$inferInsert>;

async function violation(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const cause = error instanceof DatabaseError ? error : (error as { cause?: unknown }).cause;
    if (cause instanceof DatabaseError && cause.code === '23514') return cause.constraint;
    throw error;
  }
  return undefined;
}

describe('tabela generator.executions', () => {
  it('aceita custo nulo, sem site nem conteúdo, e devolve o custo exato quando há', async () => {
    await db.insert(executions).values([
      { ...base, siteId: null, contentId: null, costUsd: null, outcome: 'succeeded' },
      { ...base, costUsd: 0.000123, outcome: 'succeeded' },
    ]);
    const rows = await db.select({ cost: executions.costUsd }).from(executions);
    expect(rows.map((r) => r.cost).sort()).toEqual([0.000123, null]);
  });

  it('aceita a falha com motivo, antes da chamada ao modelo (sem prompt nem tokens)', async () => {
    await db.insert(executions).values({
      ...base,
      prompt: null,
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      outcome: 'failed',
      failureReason: 'provider_unavailable',
    });
    expect(await db.$count(executions)).toBe(1);
  });

  it('recusa a falha sem motivo', async () => {
    expect(await violation(db.insert(executions).values({ ...base, outcome: 'failed' }))).toBe(
      'executions_failure_reason_check',
    );
  });

  it('recusa o motivo num sucesso e um desfecho fora da lista', async () => {
    expect(
      await violation(
        db.insert(executions).values({ ...base, outcome: 'succeeded', failureReason: 'x' }),
      ),
    ).toBe('executions_failure_reason_check');
    expect(
      await violation(db.insert(executions).values({ ...base, outcome: 'cancelled' as 'failed' })),
    ).toBe('executions_outcome_check');
  });
});
