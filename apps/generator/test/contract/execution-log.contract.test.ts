import type { AddressInfo } from 'node:net';

import { EXAMPLE_RECIPE_ID, RunRecipeResponseSchema } from '@orakel/generator-contract';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productionSteps, productions } from '../../src/db/schema.ts';
import {
  createExecutionLog,
  ExecutionNotOpenError,
  type ExecutionLog,
  type OpenExecution,
} from '../../src/executions.ts';
import { singleModel } from '../../src/llm/model.ts';
import { createGeneratorServer } from '../../src/server.ts';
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
  await db.delete(productionSteps);
  await db.delete(productions);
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
    expect(await row(id)).toMatchObject({ siteId: null, contentId: null, stepId: null });
  });

  it('abre ligada à etapa de produção que a paga', async () => {
    const [production] = await db
      .insert(productions)
      .values({ siteId: 'exemplo-a', pipeline: 'example', request: {}, state: 'running' })
      .returning({ id: productions.id });
    const [step] = await db
      .insert(productionSteps)
      .values({ productionId: Number(production?.id), step: 'intro' })
      .returning({ id: productionSteps.id });
    const id = await log.open({ ...open, stepId: step?.id });
    expect(await row(id)).toMatchObject({ stepId: step?.id });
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

describe('executar receita com o registro no Postgres', () => {
  const TOKEN = 'token-do-backoffice-para-o-motor-0001';
  const API_KEY = 'sk-ant-chave-falsa-que-nunca-sai-0001';
  const BODY = JSON.stringify({
    mode: 'generate',
    recipeId: EXAMPLE_RECIPE_ID,
    profile: { theme_audience: 'Receitas veganas.', editorial_style: 'Direto.' },
    source: { siteId: 'exemplo-a', contentId: 7 },
  });

  it('grava a execução e a falha sem o token de serviço nem a chave do provedor', async () => {
    const doGenerate = vi
      .fn<MockLanguageModelV4['doGenerate']>()
      .mockResolvedValueOnce({
        content: [{ type: 'text', text: JSON.stringify({ text: 'Apresentação.' }) }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 30, noCache: 30, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 12, text: 12, reasoning: undefined },
        },
        response: { modelId: 'claude-haiku-5-5' },
        warnings: [],
      })
      .mockRejectedValueOnce(
        new APICallError({
          message: `falha com x-api-key ${API_KEY} e Bearer ${TOKEN}`,
          url: 'https://api.anthropic.com/v1/messages',
          requestBodyValues: { apiKey: API_KEY },
          statusCode: 401,
          responseBody: `{"error":"${API_KEY}"}`,
          isRetryable: false,
        }),
      );
    const server = createGeneratorServer(
      {
        GENERATOR_VERSION: '1.2.3',
        GENERATOR_SERVICE_TOKEN: TOKEN,
        GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
        PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
      },
      singleModel({
        id: 'anthropic:claude-haiku-5-5',
        provider: 'anthropic',
        languageModel: new MockLanguageModelV4({ modelId: 'claude-haiku-5-5', doGenerate }),
      }),
      db,
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/run-recipe`;
    const post = () =>
      fetch(url, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: BODY });
    try {
      const ok = await post();
      expect(ok.status).toBe(200);
      const { runId } = RunRecipeResponseSchema.parse(await ok.json());
      expect((await post()).status).toBe(503);

      const rows = await db.select().from(executions).orderBy(executions.id);
      expect(rows.map((r) => [String(r.id), r.outcome, r.failureReason])).toEqual([
        [runId, 'succeeded', null],
        [expect.any(String), 'failed', 'provider_error'],
      ]);
      expect(rows[0]).toMatchObject({ siteId: 'exemplo-a', contentId: 7, inputTokens: 30 });
      // Cada coluna, como texto, de cada linha.
      const { rows: text } = await db.execute<{ row: string }>(
        sql`select e::text as row from generator.executions e`,
      );
      expect(text).toHaveLength(2);
      for (const { row } of text) {
        expect(row).not.toContain(TOKEN);
        expect(row).not.toContain(API_KEY);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
