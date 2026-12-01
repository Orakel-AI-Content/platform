import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions } from '../../src/db/schema.ts';
import {
  createExecutionLog,
  ExecutionNotOpenError,
  type ExecutionLog,
  type OpenExecution,
} from '../../src/executions.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

let temp: TempDatabase;
let db: Db;
let log: ExecutionLog;
beforeAll(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  log = createExecutionLog(db);
});
afterAll(async () => {
  await temp.drop();
});
beforeEach(async () => {
  await db.delete(executions);
});

const STARTED = new Date('2026-12-01T10:00:00.000Z');
const open: OpenExecution = {
  source: { siteId: 'exemplo-a', contentId: 7 },
  recipe: { id: 'example', version: 1 },
  inputs: { mode: 'generate', profile: { theme_audience: 'Quem cozinha' } },
  prompt: { system: 'Regras.', prompt: 'Escreva.' },
  model: 'anthropic:claude-haiku-5-5',
  startedAt: STARTED,
};

async function row(id: string) {
  const [found] = await db.select().from(executions);
  expect(String(found?.id)).toBe(id);
  return found;
}

describe('registro de execuções no Postgres', () => {
  it('abre como running, com origem, entradas e prompt, sem fim nem duração', async () => {
    const id = await log.open(open);
    expect(id).toMatch(/^[1-9]\d*$/);
    expect(await row(id)).toMatchObject({
      siteId: 'exemplo-a',
      contentId: 7,
      recipeId: 'example',
      recipeVersion: 1,
      inputs: open.inputs,
      prompt: JSON.stringify(open.prompt),
      model: 'anthropic:claude-haiku-5-5',
      outcome: 'running',
      durationMs: null,
      finishedAt: null,
      startedAt: STARTED,
    });
  });

  it('sem origem, abre sem site nem conteúdo', async () => {
    const id = await log.open({ ...open, source: undefined });
    expect(await row(id)).toMatchObject({ siteId: null, contentId: null });
  });

  it('fecha com sucesso: modelo que respondeu, tokens, custo e duração', async () => {
    const id = await log.open(open);
    await log.close(id, {
      outcome: 'succeeded',
      model: 'anthropic:claude-haiku-5-5-20261001',
      usage: { inputTokens: 30, outputTokens: 12 },
      costUsd: 0.000009,
      finishedAt: new Date(STARTED.getTime() + 1234),
    });
    expect(await row(id)).toMatchObject({
      outcome: 'succeeded',
      failureReason: null,
      model: 'anthropic:claude-haiku-5-5-20261001',
      inputTokens: 30,
      outputTokens: 12,
      costUsd: 0.000009,
      durationMs: 1234,
    });
  });

  it('fecha com falha: motivo, e uso e custo desconhecidos ficam nulos', async () => {
    const id = await log.open(open);
    await log.close(id, {
      outcome: 'failed',
      reason: 'provider_timeout',
      model: open.model,
      usage: null,
      costUsd: null,
      finishedAt: new Date(STARTED.getTime() + 80_000),
    });
    expect(await row(id)).toMatchObject({
      outcome: 'failed',
      failureReason: 'provider_timeout',
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      durationMs: 80_000,
    });
  });

  it('não fecha duas vezes nem um id que não existe', async () => {
    const id = await log.open(open);
    const done = {
      outcome: 'succeeded',
      model: open.model,
      usage: null,
      costUsd: null,
      finishedAt: STARTED,
    } as const;
    await log.close(id, done);
    await expect(log.close(id, done)).rejects.toBeInstanceOf(ExecutionNotOpenError);
    await expect(log.close('999999', done)).rejects.toBeInstanceOf(ExecutionNotOpenError);
  });
});
