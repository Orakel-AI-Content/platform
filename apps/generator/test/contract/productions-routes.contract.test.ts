import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CORRECTION_PIPELINE_ID,
  MissingSectionsErrorSchema,
  ErrorResponseSchema,
  ProduceArticleRequestSchema,
  ProduceArticleResponseSchema,
  ProductionProgressSchema,
} from '@orakel/generator-contract';
import { eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { productionSteps, productions } from '../../src/db/schema.ts';
import { migrateQueue, QUEUE_SCHEMA } from '../../src/jobs/runner.ts';
import { resolveModel, singleModel } from '../../src/llm/model.ts';
import { ARTICLE_PIPELINE_ID } from '../../src/pipelines/article.ts';
import { EXAMPLE_PIPELINE_ID } from '../../src/pipelines/example.ts';
import { createGeneratorServer } from '../../src/server.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Rotas de produção (platform#1072) no Postgres de verdade, com a fila do motor
// (generator_worker): o pedido grava a produção e enfileira a primeira etapa sem rodá-la (não há
// runner aqui), e a consulta devolve o andamento no contrato em cada estado.

const TOKEN = 'token-do-backoffice-para-o-motor-0001';
const logger = pino({ level: 'silent' });

let temp: TempDatabase;
let db: Db;
let server: Server;
let base: string;

beforeAll(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  await migrateQueue(temp.pool, logger);
  server = createGeneratorServer(
    {
      GENERATOR_VERSION: '1.2.3',
      GENERATOR_SERVICE_TOKEN: TOKEN,
      GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
      PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
    },
    singleModel(resolveModel('fixture')),
    db,
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await temp.drop();
});
beforeEach(async () => {
  await temp.pool.query(`delete from "${QUEUE_SCHEMA}"._private_jobs`);
  await db.delete(productionSteps);
  await db.delete(productions);
});

const request = {
  siteId: 'jardim',
  pipelineId: EXAMPLE_PIPELINE_ID,
  brief: 'Como podar roseiras no inverno.',
  attachments: ['Ficha da roseira.'],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
  extraInstructions: 'Tom leve.',
};

async function call(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
  });
  return { status: res.status, body: await res.json() };
}

const produce = (body: unknown) =>
  call('/v1/productions', { method: 'POST', body: JSON.stringify(body) });
const progress = (id: string) => call(`/v1/productions/${id}`);

async function jobCount(): Promise<number> {
  const { rows } = await temp.pool.query<{ count: number }>(
    `select count(*)::int as count from "${QUEUE_SCHEMA}"._private_jobs`,
  );
  return rows[0]?.count ?? 0;
}

async function producedId(): Promise<string> {
  const res = await produce(request);
  expect(res.status).toBe(200);
  return ProduceArticleResponseSchema.parse(res.body).productionId;
}

describe('POST /v1/productions', () => {
  it('responde o id sem rodar etapa, com a produção gravada como veio e a 1ª etapa na fila', async () => {
    const id = await producedId();
    const [row] = await db
      .select()
      .from(productions)
      .where(eq(productions.id, Number(id)));
    expect(row).toMatchObject({
      siteId: 'jardim',
      pipeline: EXAMPLE_PIPELINE_ID,
      request: ProduceArticleRequestSchema.parse(request),
      state: 'running',
    });
    expect(await db.select().from(productionSteps)).toEqual([]);
    expect(await jobCount()).toBe(1);
  });

  it('guarda o autor do pedido como veio', async () => {
    const res = await produce({ ...request, authorId: 7 });
    expect(res.status).toBe(200);
    const [row] = await db.select().from(productions);
    expect(row?.request).toMatchObject({ authorId: 7 });
  });

  it('perfil sem as seções do pipeline: 422 com a lista, sem produção nem job', async () => {
    const res = await produce({ ...request, pipelineId: ARTICLE_PIPELINE_ID });
    expect(res.status).toBe(422);
    expect(MissingSectionsErrorSchema.parse(res.body).error).toMatchObject({
      code: 'missing_profile_sections',
      missingSections: ['visual_style'],
    });
    expect(await db.select().from(productions)).toEqual([]);
    expect(await jobCount()).toBe(0);
  });

  it.each([
    ['fora do contrato', { ...request, siteId: '' }],
    ['com pipeline desconhecido', { ...request, pipelineId: 'nao-existe' }],
    ['com autor que não é inteiro positivo', { ...request, authorId: 0 }],
    ['de correção sem os dados da correção', { ...request, pipelineId: CORRECTION_PIPELINE_ID }],
  ])('pedido %s: 400 bad_request, sem produção nem job', async (_, body) => {
    const res = await produce(body);
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('bad_request');
    expect(await db.select().from(productions)).toEqual([]);
    expect(await jobCount()).toBe(0);
  });

  it('se o enfileiramento falha, responde internal e a produção não fica gravada', async () => {
    // Sem a função add_job, a transação cai depois do INSERT da produção.
    await temp.pool.query(`alter schema "${QUEUE_SCHEMA}" rename to fila_fora`);
    try {
      const res = await produce(request);
      expect(res.status).toBe(500);
      expect(ErrorResponseSchema.parse(res.body).error.code).toBe('internal');
    } finally {
      await temp.pool.query(`alter schema fila_fora rename to "${QUEUE_SCHEMA}"`);
    }
    expect(await db.select().from(productions)).toEqual([]);
    expect(await jobCount()).toBe(0);
  });
});

describe('GET /v1/productions/:id', () => {
  // As etapas do pipeline de exemplo, na ordem dele: vêm em todo andamento.
  const EXAMPLE_STAGES = ['brief', 'published', 'intro', 'assemble', 'deliver'];

  it('logo depois do pedido: em curso, na primeira etapa', async () => {
    const id = await producedId();
    const res = await progress(id);
    expect(res.status).toBe(200);
    expect(ProductionProgressSchema.parse(res.body)).toEqual({
      status: 'running',
      productionId: id,
      siteId: 'jardim',
      pipelineId: EXAMPLE_PIPELINE_ID,
      stages: EXAMPLE_STAGES,
      completedStages: [],
      contentId: null,
      currentStage: 'brief',
    });
  });

  it('no meio: as concluídas em ordem e a etapa atual', async () => {
    const id = Number(await producedId());
    await db.insert(productionSteps).values([
      {
        productionId: id,
        step: 'brief',
        attempts: 1,
        result: {},
        finishedAt: new Date('2026-12-01T10:00:00Z'),
      },
      {
        productionId: id,
        step: 'published',
        attempts: 1,
        result: {},
        finishedAt: new Date('2026-12-01T10:01:00Z'),
      },
      { productionId: id, step: 'intro', attempts: 2 },
    ]);
    const res = await progress(String(id));
    expect(ProductionProgressSchema.parse(res.body)).toMatchObject({
      status: 'running',
      stages: EXAMPLE_STAGES,
      completedStages: ['brief', 'published'],
      currentStage: 'intro',
    });
  });

  it('concluída: todas as etapas e o conteúdo entregue', async () => {
    const id = Number(await producedId());
    await db.insert(productionSteps).values(
      ['brief', 'published', 'intro', 'assemble'].map((step, index) => ({
        productionId: id,
        step,
        attempts: 1,
        result: {},
        finishedAt: new Date(`2026-12-01T10:0${String(index)}:00Z`),
      })),
    );
    await db
      .update(productions)
      .set({ state: 'completed', contentId: 42, finishedAt: sql`now()` })
      .where(eq(productions.id, id));
    const res = await progress(String(id));
    expect(ProductionProgressSchema.parse(res.body)).toMatchObject({
      status: 'completed',
      stages: EXAMPLE_STAGES,
      completedStages: ['brief', 'published', 'intro', 'assemble'],
      currentStage: null,
      contentId: 42,
    });
  });

  it('parada: o motivo e a etapa em que parou', async () => {
    const id = Number(await producedId());
    await db.insert(productionSteps).values([
      { productionId: id, step: 'brief', attempts: 1, result: {}, finishedAt: sql`now()` },
      { productionId: id, step: 'published', attempts: 1, result: {}, finishedAt: sql`now()` },
      { productionId: id, step: 'intro', attempts: 3 },
    ]);
    await db
      .update(productions)
      .set({ state: 'stopped', stopReason: 'attempts_exhausted', finishedAt: sql`now()` })
      .where(eq(productions.id, id));
    const res = await progress(String(id));
    expect(ProductionProgressSchema.parse(res.body)).toMatchObject({
      status: 'stopped',
      stages: EXAMPLE_STAGES,
      completedStages: ['brief', 'published'],
      currentStage: null,
      stopReason: 'attempts_exhausted',
      stoppedAtStage: 'intro',
    });
  });

  it.each(['999999', 'abc'])('id %s: 404 not_found', async (id) => {
    const res = await progress(id);
    expect(res.status).toBe(404);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('not_found');
  });
});
