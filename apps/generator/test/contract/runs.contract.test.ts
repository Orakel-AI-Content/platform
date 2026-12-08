import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ArticleCostSchema,
  ContentResearchSchema,
  ContentRunsSchema,
  ErrorResponseSchema,
  EXAMPLE_RECIPE_ID,
  RunRecipeResponseSchema,
  RunSchema,
  SiteCostSchema,
  SiteGenerationsSchema,
} from '@orakel/generator-contract';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productions, productionSteps } from '../../src/db/schema.ts';
import { resolveModel, singleModel } from '../../src/llm/model.ts';
import { createGeneratorServer } from '../../src/server.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

const TOKEN = 'token-do-backoffice-para-o-motor-0001';
// Chave falsa do provedor: o servidor a recebe no modelo e nenhuma resposta pode trazê-la.
const API_KEY = 'sk-ant-chave-falsa-que-nunca-sai-0001';

let temp: TempDatabase;
let db: Db;
let server: Server;
let base: string;

beforeAll(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  server = createGeneratorServer(
    {
      GENERATOR_VERSION: '1.2.3',
      GENERATOR_SERVICE_TOKEN: TOKEN,
      GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
      PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
    },
    singleModel(resolveModel('anthropic:claude-haiku-5-5', { anthropic: API_KEY })),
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
  await db.delete(executions);
  await db.delete(productionSteps);
  await db.delete(productions);
});

const bodies: string[] = [];
async function get(path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  const text = await res.text();
  bodies.push(text);
  return { status: res.status, body: JSON.parse(text) as unknown };
}

const seed = {
  siteId: 'site-a',
  contentId: 7,
  recipeId: 'example',
  recipeVersion: 1,
  inputs: {
    mode: 'generate',
    recipeId: 'example',
    source: { siteId: 'site-a', contentId: 7 },
    profile: { theme_audience: 'Jardinagem' },
  },
  prompt: 'Escreva um texto curto.',
  model: 'anthropic:claude-haiku-5-5',
  inputTokens: 10,
  outputTokens: 20,
  costUsd: 0.1,
  durationMs: 1200,
  outcome: 'succeeded',
  startedAt: new Date('2026-12-10T10:00:00Z'),
  finishedAt: new Date('2026-12-10T10:00:01.2Z'),
} satisfies typeof executions.$inferInsert;

type Insert = typeof executions.$inferInsert;
async function insert(...rows: Partial<Insert>[]): Promise<string[]> {
  const ids = await db
    .insert(executions)
    .values(rows.map((row) => ({ ...seed, ...row })))
    .returning({ id: executions.id });
  return ids.map((r) => String(r.id));
}

describe('GET /v1/runs/:id', () => {
  it('devolve receita e versão, modelo, entradas, tokens, custo, duração e desfecho', async () => {
    const [id] = await insert({
      recipeVersion: 3,
      inputs: {
        mode: 'adjust',
        recipeId: 'example',
        profile: { seo: 'palavras' },
        currentOutput: { text: 'atual' },
        comment: 'mais curto',
        summary: 'encurtado',
      },
    });
    const { status, body } = await get(`/v1/runs/${id ?? ''}`);
    expect(status).toBe(200);
    expect(RunSchema.parse(body)).toEqual({
      id,
      source: { siteId: 'site-a', contentId: 7 },
      recipe: { id: 'example', version: 3 },
      inputs: {
        mode: 'adjust',
        profile: { seo: 'palavras' },
        currentOutput: { text: 'atual' },
        comment: 'mais curto',
        summary: 'encurtado',
      },
      model: 'anthropic:claude-haiku-5-5',
      usage: { inputTokens: 10, outputTokens: 20 },
      costUsd: 0.1,
      durationMs: 1200,
      startedAt: '2026-12-10T10:00:00.000Z',
      outcome: { status: 'succeeded' },
    });
  });

  it('id inexistente responde 404 not_found', async () => {
    const { status, body } = await get('/v1/runs/999999');
    expect(status).toBe(404);
    expect(ErrorResponseSchema.parse(body).error.code).toBe('not_found');
  });

  it('a falha antes do modelo sai com tokens zerados, custo nulo e o motivo', async () => {
    const [id] = await insert({
      prompt: null,
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      outcome: 'failed',
      failureReason: 'provider_unavailable',
    });
    const run = RunSchema.parse((await get(`/v1/runs/${id ?? ''}`)).body);
    expect(run.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(run.costUsd).toBeNull();
    expect(run.outcome).toEqual({ status: 'failed', reason: 'provider_unavailable' });
  });
});

describe('GET /v1/sites/:siteId/contents/:contentId/runs', () => {
  it('devolve só as execuções do conteúdo, em ordem de início, com o custo somado', async () => {
    const [later, earlier, unknown] = await insert(
      { startedAt: new Date('2026-12-10T12:00:00Z'), costUsd: 0.2 },
      { startedAt: new Date('2026-12-10T09:00:00Z'), costUsd: 0.1 },
      { startedAt: new Date('2026-12-10T15:00:00Z'), costUsd: null },
      { contentId: 8, costUsd: 5 },
      { siteId: 'site-b', costUsd: 7 },
      { siteId: null, contentId: null, costUsd: 9 },
    );
    const { status, body } = await get('/v1/sites/site-a/contents/7/runs');
    expect(status).toBe(200);
    const result = ContentRunsSchema.parse(body);
    expect(result.runs.map((run) => run.id)).toEqual([earlier, later, unknown]);
    expect(result.runs[2]?.costUsd).toBeNull();
    expect(result).toMatchObject({
      siteId: 'site-a',
      contentId: 7,
      knownCostUsd: 0.3,
      runCount: 3,
      unknownCostRunCount: 1,
    });
  });

  it('conteúdo sem execuções responde 200 com lista vazia e totais zerados', async () => {
    const result = ContentRunsSchema.parse((await get('/v1/sites/site-a/contents/1/runs')).body);
    expect(result).toEqual({
      siteId: 'site-a',
      contentId: 1,
      runs: [],
      knownCostUsd: 0,
      runCount: 0,
      unknownCostRunCount: 0,
    });
  });
});

describe('GET /v1/sites/:siteId/cost', () => {
  it('soma o custo do site no período, inclusive as falhas, e conta o desconhecido à parte', async () => {
    await insert(
      // dentro do período (1º a 31 de dezembro, inclusivos, em UTC)
      { startedAt: new Date('2026-12-01T00:00:00Z'), costUsd: 0.123456 },
      { startedAt: new Date('2026-12-31T23:59:59.999Z'), costUsd: 0.000001 },
      {
        startedAt: new Date('2026-12-15T10:00:00Z'),
        costUsd: 0.5,
        outcome: 'failed',
        failureReason: 'provider_unavailable',
      },
      { startedAt: new Date('2026-12-16T10:00:00Z'), costUsd: null },
      { startedAt: new Date('2026-12-17T10:00:00Z'), contentId: null, costUsd: 1 },
      // fora: antes, depois, outro site e sem site
      { startedAt: new Date('2026-11-30T23:59:59.999Z'), costUsd: 10 },
      { startedAt: new Date('2027-01-01T00:00:00Z'), costUsd: 20 },
      { siteId: 'site-b', costUsd: 30 },
      { siteId: null, contentId: null, costUsd: 40 },
    );
    const { status, body } = await get('/v1/sites/site-a/cost?from=2026-12-01&to=2026-12-31');
    expect(status).toBe(200);
    expect(SiteCostSchema.parse(body)).toEqual({
      siteId: 'site-a',
      from: '2026-12-01',
      to: '2026-12-31',
      knownCostUsd: 1.623457,
      runCount: 5,
      unknownCostRunCount: 1,
    });
  });

  it('custo desconhecido não entra como zero: só desconhecidos somam 0 e contam à parte', async () => {
    await insert({ costUsd: null }, { costUsd: null });
    const cost = SiteCostSchema.parse(
      (await get('/v1/sites/site-a/cost?from=2026-12-10&to=2026-12-10')).body,
    );
    expect(cost).toMatchObject({ knownCostUsd: 0, runCount: 2, unknownCostRunCount: 2 });
  });

  it('fim antes do início responde 400 bad_request', async () => {
    const { status, body } = await get('/v1/sites/site-a/cost?from=2026-12-31&to=2026-12-01');
    expect(status).toBe(400);
    expect(ErrorResponseSchema.parse(body).error.code).toBe('bad_request');
  });
});

describe('GET /v1/sites/:siteId/contents/:contentId/cost', () => {
  async function produce(
    values: Partial<typeof productions.$inferInsert> = {},
  ): Promise<{ id: number; step: (name: string, attempts?: number) => Promise<number> }> {
    const [row] = await db
      .insert(productions)
      .values({
        siteId: 'site-a',
        pipeline: 'example',
        request: { siteId: 'site-a', pipelineId: 'example', brief: 'Pauta.', profile: {} },
        state: 'completed',
        contentId: 7,
        finishedAt: new Date('2026-12-10T11:00:00Z'),
        createdAt: new Date('2026-12-10T09:00:00Z'),
        ...values,
      })
      .returning({ id: productions.id });
    if (!row) throw new Error('produção não criada');
    let order = 0;
    return {
      id: row.id,
      step: async (name, attempts = 1) => {
        order += 1;
        const [step] = await db
          .insert(productionSteps)
          .values({
            productionId: row.id,
            step: name,
            attempts,
            startedAt: new Date(`2026-12-10T10:0${String(order)}:00Z`),
          })
          .returning({ id: productionSteps.id });
        if (!step) throw new Error('etapa não criada');
        return step.id;
      },
    };
  }
  const stepRun = { siteId: null, contentId: null } as const;

  async function articleCost(path = '/v1/sites/site-a/contents/7/cost') {
    const { status, body } = await get(path);
    expect(status).toBe(200);
    return ArticleCostSchema.parse(body);
  }

  it('devolve as três etapas da produção, cada uma com a soma das suas execuções, e o total', async () => {
    const production = await produce();
    const outline = await production.step('outline');
    const draft = await production.step('draft');
    const review = await production.step('review');
    await insert(
      { ...stepRun, stepId: outline, costUsd: 0.1 },
      { ...stepRun, stepId: draft, costUsd: 0.25 },
      { ...stepRun, stepId: review, costUsd: 0.05 },
      // Execução de outro conteúdo, fora de produção: não entra.
      { costUsd: 9 },
    );

    const cost = await articleCost();
    expect(cost.productions).toHaveLength(1);
    expect(cost.productions[0]).toMatchObject({
      productionId: String(production.id),
      status: 'completed',
      requestedAt: '2026-12-10T09:00:00.000Z',
      stages: [
        { stageId: 'outline', attempts: 1, knownCostUsd: 0.1, runCount: 1, unknownCostRunCount: 0 },
        { stageId: 'draft', attempts: 1, knownCostUsd: 0.25, runCount: 1, unknownCostRunCount: 0 },
        { stageId: 'review', attempts: 1, knownCostUsd: 0.05, runCount: 1, unknownCostRunCount: 0 },
      ],
      runCount: 3,
      unknownCostRunCount: 0,
    });
    expect(cost.productions[0]?.knownCostUsd).toBeCloseTo(0.4, 9);
    expect(cost.knownCostUsd).toBeCloseTo(0.4, 9);
    expect(cost).toMatchObject({ siteId: 'site-a', contentId: 7, runCount: 3 });
  });

  it('etapa com duas tentativas soma as duas execuções, inclusive a que falhou', async () => {
    const production = await produce();
    const draft = await production.step('draft', 2);
    await insert(
      {
        ...stepRun,
        stepId: draft,
        costUsd: 0.2,
        outcome: 'failed',
        failureReason: 'invalid_output',
      },
      { ...stepRun, stepId: draft, costUsd: 0.3 },
    );

    const [stage] = (await articleCost()).productions[0]?.stages ?? [];
    expect(stage).toMatchObject({ stageId: 'draft', attempts: 2, runCount: 2 });
    expect(stage?.knownCostUsd).toBeCloseTo(0.5, 9);
  });

  it('execução de custo nulo conta como desconhecida e não soma zero', async () => {
    const production = await produce();
    const draft = await production.step('draft', 2);
    await insert(
      { ...stepRun, stepId: draft, costUsd: 0.2 },
      { ...stepRun, stepId: draft, costUsd: null },
    );

    const cost = await articleCost();
    expect(cost.productions[0]?.stages[0]).toMatchObject({
      knownCostUsd: 0.2,
      runCount: 2,
      unknownCostRunCount: 1,
    });
    expect(cost).toMatchObject({ knownCostUsd: 0.2, runCount: 2, unknownCostRunCount: 1 });
  });

  it('traz a instrução extra do pedido, e a omite quando não havia', async () => {
    const withExtra = await produce({
      request: {
        siteId: 'site-a',
        pipelineId: 'example',
        brief: 'Pauta.',
        profile: {},
        extraInstructions: 'Cite uma fonte.',
      },
    });
    const without = await produce({ createdAt: new Date('2026-12-11T09:00:00Z') });

    const cost = await articleCost();
    expect(cost.productions.map((p) => p.productionId)).toEqual([
      String(withExtra.id),
      String(without.id),
    ]);
    expect(cost.productions[0]?.extraInstructions).toBe('Cite uma fonte.');
    expect(cost.productions[1]).not.toHaveProperty('extraInstructions');
    expect(JSON.stringify(cost)).not.toContain('Pauta.');
  });

  it('só as produções que entregaram aquele conteúdo naquele site', async () => {
    await produce({ contentId: 8 });
    await produce({ siteId: 'site-b' });
    await produce({ state: 'stopped', stopReason: 'stalled', contentId: null });

    expect(await articleCost()).toEqual({
      siteId: 'site-a',
      contentId: 7,
      productions: [],
      knownCostUsd: 0,
      runCount: 0,
      unknownCostRunCount: 0,
    });
  });

  it('execução aberta (running) não entra na soma da etapa', async () => {
    const production = await produce({ state: 'running', finishedAt: null });
    const draft = await production.step('draft', 2);
    await insert(
      { ...stepRun, stepId: draft, costUsd: 0.1 },
      {
        ...stepRun,
        stepId: draft,
        costUsd: 3,
        outcome: 'running',
        durationMs: null,
        finishedAt: null,
      },
    );

    const cost = await articleCost();
    expect(cost.productions[0]).toMatchObject({
      status: 'running',
      knownCostUsd: 0.1,
      runCount: 1,
    });
  });

  it.each([`/v1/sites/${'x'.repeat(101)}/contents/7/cost`, '/v1/sites/site-a/contents/abc/cost'])(
    '%s responde 400 bad_request',
    async (path) => {
      const { status, body } = await get(path);
      expect(status).toBe(400);
      expect(ErrorResponseSchema.parse(body).error.code).toBe('bad_request');
    },
  );

  it('sem Bearer responde 401 unauthorized', async () => {
    const res = await fetch(`${base}/v1/sites/site-a/contents/7/cost`);
    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });
});

describe('GET /v1/sites/:siteId/contents/:contentId/research', () => {
  const sources = [
    { url: 'https://exemplo.com/a', title: 'Página A' },
    { url: 'https://exemplo.com/b', title: 'Página B' },
  ];
  const suggestions = [
    { kind: 'category', name: 'Hortas urbanas' },
    { kind: 'tag', name: 'Compostagem' },
  ];
  const researchResult = (list = sources) => ({
    outline: { angle: 'Recorte.', sections: [{ heading: 'Seção', points: ['Ponto'] }] },
    sources: list,
  });
  const seoResult = (list: unknown = suggestions) => ({
    seo: { title: 'Título de SEO', description: 'Descrição de SEO.' },
    categoryIds: [1],
    tagIds: [],
    suggestions: list,
  });

  /** Produção do site-a com as etapas dadas, cada uma concluída com o resultado. */
  async function produce(
    values: Partial<typeof productions.$inferInsert>,
    results: Record<string, unknown>,
  ): Promise<void> {
    const finished = values.state !== 'running' && values.state !== 'queued';
    const [row] = await db
      .insert(productions)
      .values({
        siteId: 'site-a',
        pipeline: 'article',
        request: { siteId: 'site-a', pipelineId: 'article', brief: 'Pauta.', profile: {} },
        state: 'completed',
        contentId: 7,
        finishedAt: finished ? new Date('2026-12-10T11:00:00Z') : null,
        ...values,
      })
      .returning({ id: productions.id });
    if (!row) throw new Error('produção não criada');
    for (const [step, result] of Object.entries(results)) {
      await db
        .insert(productionSteps)
        .values({ productionId: row.id, step, attempts: 1, result, finishedAt: new Date() });
    }
  }

  async function research(path = '/v1/sites/site-a/contents/7/research') {
    const { status, body } = await get(path);
    expect(status).toBe(200);
    return ContentResearchSchema.parse(body);
  }

  it('devolve as fontes da pesquisa e as sugestões do SEO da produção que entregou o conteúdo', async () => {
    await produce({}, { research: researchResult(), write: {}, seo: seoResult() });

    expect(await research()).toEqual({
      siteId: 'site-a',
      contentId: 7,
      sources: [
        { title: 'Página A', url: 'https://exemplo.com/a' },
        { title: 'Página B', url: 'https://exemplo.com/b' },
      ],
      suggestions,
    });
  });

  it('conteúdo sem produção devolve as duas listas vazias', async () => {
    await produce({ contentId: 8 }, { research: researchResult(), seo: seoResult() });

    expect(await research()).toEqual({
      siteId: 'site-a',
      contentId: 7,
      sources: [],
      suggestions: [],
    });
  });

  it('ignora produção de outro pipeline, de outro site e não concluída', async () => {
    await produce({ pipeline: 'correction' }, { correct: {} });
    await produce({ siteId: 'site-b' }, { research: researchResult(), seo: seoResult() });
    await produce(
      { state: 'stopped', stopReason: 'attempts_exhausted' },
      { research: researchResult(), seo: seoResult() },
    );
    await produce({ state: 'running' }, { research: researchResult() });

    const found = await research();
    expect(found.sources).toEqual([]);
    expect(found.suggestions).toEqual([]);
  });

  it('com mais de uma produção article concluída, vale a mais recente', async () => {
    await produce(
      { finishedAt: new Date('2026-12-09T11:00:00Z') },
      {
        research: researchResult([{ url: 'https://antiga.com', title: 'Antiga' }]),
        seo: seoResult([]),
      },
    );
    await produce({}, { research: researchResult(), seo: seoResult() });

    const found = await research();
    expect(found.sources.map(({ url }) => url)).toEqual([
      'https://exemplo.com/a',
      'https://exemplo.com/b',
    ]);
    expect(found.suggestions).toEqual(suggestions);
  });

  it('resultado gravado fora do schema responde 500 internal', async () => {
    await produce(
      {},
      { research: researchResult(), seo: seoResult([{ kind: 'series', name: 'X' }]) },
    );

    const { status, body } = await get('/v1/sites/site-a/contents/7/research');
    expect(status).toBe(500);
    expect(ErrorResponseSchema.parse(body).error.code).toBe('internal');
  });

  it.each([
    `/v1/sites/${'x'.repeat(101)}/contents/7/research`,
    '/v1/sites/site-a/contents/abc/research',
    '/v1/sites/site-a/contents/0/research',
  ])('%s responde 400 bad_request', async (path) => {
    const { status, body } = await get(path);
    expect(status).toBe(400);
    expect(ErrorResponseSchema.parse(body).error.code).toBe('bad_request');
  });

  it('sem Bearer responde 401 unauthorized', async () => {
    const res = await fetch(`${base}/v1/sites/site-a/contents/7/research`);
    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });
});

type ProductionInsert = typeof productions.$inferInsert;
/** Produção do site-a, com uma etapa para cada lista de execuções de `stepRuns`. */
async function insertProduction(
  values: Partial<ProductionInsert>,
  ...stepRuns: Partial<Insert>[][]
): Promise<string> {
  const [production] = await db
    .insert(productions)
    .values({
      siteId: 'site-a',
      pipeline: 'example',
      request: { siteId: 'site-a', pipeline: 'example' },
      state: 'running',
      ...values,
    })
    .returning({ id: productions.id });
  if (!production) throw new Error('produção não criada');
  for (const [index, runs] of stepRuns.entries()) {
    const [step] = await db
      .insert(productionSteps)
      .values({ productionId: production.id, step: `etapa-${String(index)}` })
      .returning({ id: productionSteps.id });
    if (!step) throw new Error('etapa não criada');
    await insert(...runs.map((run) => ({ contentId: null, stepId: step.id, ...run })));
  }
  return String(production.id);
}

const DECEMBER = '/v1/sites/site-a/generations?from=2026-12-01&to=2026-12-31';
async function generations() {
  const { status, body } = await get(DECEMBER);
  expect(status).toBe(200);
  return SiteGenerationsSchema.parse(body);
}

describe('GET /v1/sites/:siteId/generations', () => {
  it('lista produções e gerações assistidas, da mais recente à mais antiga, com o total', async () => {
    const older = await insertProduction(
      {
        createdAt: new Date('2026-12-02T10:00:00Z'),
        state: 'completed',
        contentId: 7,
        finishedAt: new Date('2026-12-02T11:00:00Z'),
      },
      [{ costUsd: 0.1 }, { costUsd: 0.2 }],
      [{ costUsd: 0.3 }],
    );
    const newer = await insertProduction({ createdAt: new Date('2026-12-20T10:00:00Z') }, [
      { costUsd: 0.4 },
    ]);
    const [first, second, third] = await insert(
      { startedAt: new Date('2026-12-01T09:00:00Z'), costUsd: 0.01 },
      { startedAt: new Date('2026-12-15T09:00:00Z'), costUsd: 0.02, recipeId: 'site-profile' },
      { startedAt: new Date('2026-12-25T09:00:00Z'), costUsd: 0.03 },
    );
    const result = await generations();
    expect(
      result.generations.map((line) =>
        line.kind === 'article_production' ? line.productionId : line.runId,
      ),
    ).toEqual([third, newer, second, older, first]);
    expect(result).toMatchObject({
      siteId: 'site-a',
      from: '2026-12-01',
      to: '2026-12-31',
      runCount: 7,
      unknownCostRunCount: 0,
    });
    expect(result.knownCostUsd).toBeCloseTo(1.06, 9);
    expect(result.generations).toContainEqual({
      kind: 'article_production',
      productionId: older,
      pipelineId: 'example',
      contentId: 7,
      status: 'completed',
      startedAt: '2026-12-02T10:00:00.000Z',
      knownCostUsd: 0.6,
      runCount: 3,
      unknownCostRunCount: 0,
    });
  });

  it('agrupa os totais: um grupo para as produções e um por receita, somando o período', async () => {
    await insertProduction({ createdAt: new Date('2026-12-02T10:00:00Z') }, [{ costUsd: 0.5 }]);
    await insertProduction({ createdAt: new Date('2026-12-03T10:00:00Z') }, [{ costUsd: 0.25 }]);
    await insert({ costUsd: 0.1 }, { costUsd: 0.2 }, { costUsd: null, recipeId: 'site-profile' });
    const result = await generations();
    expect(result.groups).toHaveLength(3);
    expect(result.groups).toEqual(
      expect.arrayContaining([
        {
          group: { kind: 'article_production' },
          knownCostUsd: 0.75,
          runCount: 2,
          unknownCostRunCount: 0,
        },
        {
          group: { kind: 'recipe', recipeId: 'example' },
          knownCostUsd: 0.3,
          runCount: 2,
          unknownCostRunCount: 0,
        },
        {
          group: { kind: 'recipe', recipeId: 'site-profile' },
          knownCostUsd: 0,
          runCount: 1,
          unknownCostRunCount: 1,
        },
      ]),
    );
    expect(result).toMatchObject({ runCount: 5, unknownCostRunCount: 1 });
  });

  it('produção parada sai com estado, motivo e o custo gasto até a parada', async () => {
    const stopped = await insertProduction(
      {
        createdAt: new Date('2026-12-05T10:00:00Z'),
        state: 'stopped',
        stopReason: 'cost_ceiling',
        finishedAt: new Date('2026-12-05T11:00:00Z'),
      },
      [
        { costUsd: 0.7 },
        { costUsd: null, outcome: 'failed', failureReason: 'provider_unavailable' },
      ],
    );
    const [line] = (await generations()).generations;
    expect(line).toEqual({
      kind: 'article_production',
      productionId: stopped,
      pipelineId: 'example',
      contentId: null,
      status: 'stopped',
      stopReason: 'cost_ceiling',
      startedAt: '2026-12-05T10:00:00.000Z',
      knownCostUsd: 0.7,
      runCount: 2,
      unknownCostRunCount: 1,
    });
  });

  it('a produção entra pela data do pedido e conta as execuções que rodaram depois do período', async () => {
    await insertProduction({ createdAt: new Date('2026-12-31T23:00:00Z') }, [
      { costUsd: 0.4, startedAt: new Date('2027-01-01T01:00:00Z') },
    ]);
    await insertProduction({ createdAt: new Date('2026-11-30T23:00:00Z') }, [
      { costUsd: 9, startedAt: new Date('2026-12-01T01:00:00Z') },
    ]);
    const result = await generations();
    expect(result.generations).toHaveLength(1);
    expect(result).toMatchObject({ knownCostUsd: 0.4, runCount: 1 });
  });

  it('geração de outro site, fora do período ou ainda aberta não entra', async () => {
    const open = { outcome: 'running', durationMs: null, finishedAt: null, costUsd: 3 } as const;
    const [kept] = await insert(
      { costUsd: 0.1 },
      open,
      { siteId: 'site-b', costUsd: 5 },
      { siteId: null, contentId: null, costUsd: 6 },
      { startedAt: new Date('2026-11-30T23:59:59.999Z'), costUsd: 7 },
      { startedAt: new Date('2027-01-01T00:00:00Z'), costUsd: 8 },
    );
    const production = await insertProduction({ createdAt: new Date('2026-12-04T10:00:00Z') }, [
      { costUsd: 0.2 },
      open,
    ]);
    await insertProduction({ siteId: 'site-b', createdAt: new Date('2026-12-04T10:00:00Z') }, [
      { siteId: 'site-b', costUsd: 10 },
    ]);
    const result = await generations();
    expect(
      result.generations.map((line) =>
        line.kind === 'article_production' ? line.productionId : line.runId,
      ),
    ).toEqual([kept, production]);
    expect(result).toMatchObject({ runCount: 2, unknownCostRunCount: 0 });
    expect(result.knownCostUsd).toBeCloseTo(0.3, 9);
  });

  it('custo desconhecido sai nulo na linha e contado à parte, nunca como zero', async () => {
    await insert(
      { costUsd: null },
      { costUsd: null, outcome: 'failed', failureReason: 'provider_unavailable' },
    );
    const result = await generations();
    expect(result.generations.map((line) => line.kind === 'recipe_run' && line.costUsd)).toEqual([
      null,
      null,
    ]);
    // Mesmo início: o desempate é pelo id, a mais recente primeiro.
    expect(result.generations[0]).toMatchObject({
      outcome: { status: 'failed', reason: 'provider_unavailable' },
    });
    expect(result).toMatchObject({ knownCostUsd: 0, runCount: 2, unknownCostRunCount: 2 });
  });

  it('site sem gerações no período responde lista vazia e totais zerados', async () => {
    expect(await generations()).toEqual({
      siteId: 'site-a',
      from: '2026-12-01',
      to: '2026-12-31',
      generations: [],
      groups: [],
      knownCostUsd: 0,
      runCount: 0,
      unknownCostRunCount: 0,
    });
  });

  it.each([
    '/v1/sites/site-a/generations',
    '/v1/sites/site-a/generations?from=2026-12-31&to=2026-12-01',
    '/v1/sites/site-a/generations?from=2026-12&to=2026-12-31',
    `/v1/sites/${'x'.repeat(200)}/generations?from=2026-12-01&to=2026-12-31`,
  ])('%s responde 400 bad_request', async (path) => {
    const { status, body } = await get(path);
    expect(status).toBe(400);
    expect(ErrorResponseSchema.parse(body).error.code).toBe('bad_request');
  });
});

describe('execução aberta (running)', () => {
  const open = { outcome: 'running', durationMs: null, finishedAt: null, costUsd: 3 } as const;

  it('não é encontrada pelo id', async () => {
    const [id] = await insert(open);
    const { status } = await get(`/v1/runs/${id ?? ''}`);
    expect(status).toBe(404);
  });

  it('não entra nas execuções do conteúdo nem no total dele', async () => {
    const [done] = await insert({ costUsd: 0.1 }, open);
    const result = ContentRunsSchema.parse((await get('/v1/sites/site-a/contents/7/runs')).body);
    expect(result.runs.map((run) => run.id)).toEqual([done]);
    expect(result).toMatchObject({ knownCostUsd: 0.1, runCount: 1, unknownCostRunCount: 0 });
  });

  it('não entra no custo do site', async () => {
    await insert({ costUsd: 0.1 }, open, { ...open, costUsd: null });
    const cost = SiteCostSchema.parse(
      (await get('/v1/sites/site-a/cost?from=2026-12-10&to=2026-12-10')).body,
    );
    expect(cost).toMatchObject({ knownCostUsd: 0.1, runCount: 1, unknownCostRunCount: 0 });
  });
});

describe('execução com instrução extra', () => {
  it('a consulta devolve em inputs a instrução extra com que o pedido foi feito', async () => {
    const languageModel = new MockLanguageModelV4({
      modelId: 'claude-haiku-5-5',
      doGenerate: {
        content: [{ type: 'text', text: JSON.stringify({ text: 'Apresentação.' }) }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 30, noCache: 30, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 12, text: 12, reasoning: undefined },
        },
        response: { modelId: 'claude-haiku-5-5' },
        warnings: [],
      },
    });
    const mocked = createGeneratorServer(
      {
        GENERATOR_VERSION: '1.2.3',
        GENERATOR_SERVICE_TOKEN: TOKEN,
        GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
        PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
      },
      singleModel({ id: 'anthropic:claude-haiku-5-5', provider: 'anthropic', languageModel }),
      db,
    );
    await new Promise<void>((resolve) => mocked.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(mocked.address() as AddressInfo).port}/v1/run-recipe`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({
          mode: 'generate',
          recipeId: EXAMPLE_RECIPE_ID,
          profile: { theme_audience: 'Receitas veganas.', editorial_style: 'Direto.' },
          extraInstructions: 'Termine com uma pergunta.',
          source: { siteId: 'site-a' },
        }),
      });
      expect(res.status).toBe(200);
      const { runId } = RunRecipeResponseSchema.parse(await res.json());

      const { status, body } = await get(`/v1/runs/${runId}`);
      expect(status).toBe(200);
      expect(RunSchema.parse(body).inputs).toMatchObject({
        mode: 'generate',
        profile: { theme_audience: 'Receitas veganas.', editorial_style: 'Direto.' },
        extraInstructions: 'Termine com uma pergunta.',
      });
    } finally {
      await new Promise((resolve) => mocked.close(resolve));
    }
  });
});

describe('chave do provedor', () => {
  it('nenhuma resposta das consultas contém a chave nem o token de serviço', () => {
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body).not.toContain(API_KEY);
      expect(body).not.toContain(TOKEN);
    }
  });
});
