import { EXAMPLE_RECIPE_ID, ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productionSteps } from '../../src/db/schema.ts';
import { DEFAULT_LLM_MODEL, DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { createExecutionLog } from '../../src/executions.ts';
import { migrateQueue } from '../../src/jobs/runner.ts';
import { FIXTURE_RECIPE_OUTPUTS, fixtureModel } from '../../src/llm/fixture.ts';
import { singleModel, type ResolvedModel } from '../../src/llm/model.ts';
import { FIXTURE_PAGE } from '../../src/llm/search.ts';
import type { Pipeline } from '../../src/pipelines/pipeline.ts';
import { costUsd, WEB_SEARCH_PRICE_USD } from '../../src/pricing.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { exampleRecipe } from '../../src/recipes/example.ts';
import { buildRecipePrompt } from '../../src/recipes/prompt.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleImageModel } from '../../src/llm/image.ts';

// Leitura externa (platform#1090) no Postgres de verdade: a etapa que lê a web pelo
// `callRecipeWithWeb` do contexto abre e fecha uma linha em generator.executions, ligada à
// etapa, com o custo das buscas somado ao dos tokens. Pipeline de teste de uma etapa, no lugar
// do registro (o pipeline do artigo tem o seu teste em article-pipeline.contract.test.ts).

const WEB_PIPELINE_ID = 'leitura-web';
const webPipeline: Pipeline = {
  id: WEB_PIPELINE_ID,
  stages: [
    {
      id: 'research',
      run: async ({ request, callRecipeWithWeb }) => {
        const prompt = buildRecipePrompt(exampleRecipe, request.profile);
        const { output, pages } = await callRecipeWithWeb(exampleRecipe, prompt);
        return { ...output, pages };
      },
    },
  ],
};

vi.mock('../../src/pipelines/registry.ts', () => ({
  getPipeline: (pipelineId: string) =>
    pipelineId === WEB_PIPELINE_ID
      ? { ok: true, pipeline: webPipeline }
      : { ok: false, pipelineId },
}));

const logger = pino({ level: 'silent' });
const OUTPUT = FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID];

let temp: TempDatabase;
let db: Db;
beforeEach(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  await migrateQueue(temp.pool, logger);
});
afterEach(async () => {
  await temp.drop();
});

const request = ProduceArticleRequestSchema.parse({
  siteId: 'jardim',
  pipelineId: WEB_PIPELINE_ID,
  brief: 'Como podar roseiras no inverno.',
  attachments: [],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
});

function deps(model: ResolvedModel): RunStageDeps {
  return {
    db,
    models: singleModel(model),
    imageModels: singleImageModel(fixtureImageModel()),
    log: createExecutionLog(db),
    logger,
    maxAttempts: 3,
    readPublished: () => Promise.reject(new Error('leitura do publicado inesperada')),
    deliverContent: () => Promise.reject(new Error('entrega inesperada')),
    deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
    storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
    costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
    bodyImagesMax: 2,
    maxRunning: 2,
    notifyStop: noStopNotice,
    enqueue: () => Promise.resolve(),
  };
}

async function runWebStage(model: ResolvedModel) {
  const started = await startProduction(db, request, { maxAttempts: 3, maxRunning: 2 });
  if (!started.ok) throw new Error('produção não iniciada');
  const productionId = Number(started.productionId);
  const outcome = await runStage(deps(model), { productionId, stage: 'research' });
  const [step] = await db
    .select()
    .from(productionSteps)
    .where(eq(productionSteps.productionId, productionId));
  const rows = await db.select().from(executions);
  return { outcome, step, rows };
}

describe('leitura externa pelo OpenRouter (platform#1262)', () => {
  it('a etapa leva só a busca do OpenRouter, grava as fontes das anotações e soma as buscas ao custo', async () => {
    let tools: unknown;
    const languageModel = new MockLanguageModelV4({
      provider: 'openrouter.chat',
      modelId: 'fornecedor/modelo-x',
      doGenerate: (options) => {
        tools = options.tools;
        return Promise.resolve({
          content: [
            { type: 'text', text: JSON.stringify(OUTPUT) },
            // As anotações `url_citation`, como o pacote do OpenRouter as devolve.
            ...['https://a.example/poda', 'https://a.example/poda'].map((url) => ({
              type: 'source' as const,
              sourceType: 'url' as const,
              id: url,
              url,
              title: 'Poda de inverno',
            })),
          ],
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 50, noCache: 50, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 7, text: 7, reasoning: undefined },
          },
          response: {
            modelId: 'anthropic/claude-haiku-5.5',
            body: { usage: { server_tool_use_details: { web_search_requests: 3 } } },
          },
          warnings: [],
        });
      },
    });
    const id = 'openrouter:anthropic/claude-haiku-5.5';

    const { outcome, step, rows } = await runWebStage({
      id,
      provider: 'openrouter',
      languageModel,
    });

    expect(outcome).toBe('completed_production');
    expect(languageModel.doGenerateCalls).toHaveLength(1);
    expect(tools).toMatchObject([
      {
        type: 'provider',
        name: 'web_search',
        id: 'openrouter.web_search',
        args: { engine: 'exa', maxResults: 5, maxUses: 5 },
      },
    ]);
    expect(step?.result).toEqual({
      ...(OUTPUT as object),
      pages: [{ url: 'https://a.example/poda', title: 'Poda de inverno' }],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stepId: step?.id,
      model: id,
      outcome: 'succeeded',
      inputTokens: 50,
      outputTokens: 7,
    });
    // Três buscas pelo preço do OpenRouter, somadas ao custo dos tokens.
    const tokens = costUsd(id, { inputTokens: 50, outputTokens: 7 });
    expect(tokens).not.toBeNull();
    expect(rows[0]?.costUsd).toBeCloseTo(tokens! + 3 * WEB_SEARCH_PRICE_USD.openrouter, 5);
  });

  it('com o preço do modelo desconhecido, o custo da execução fica nulo', async () => {
    const languageModel = new MockLanguageModelV4({
      provider: 'openrouter.chat',
      modelId: 'fornecedor/modelo-x',
      doGenerate: () =>
        Promise.resolve({
          content: [{ type: 'text', text: JSON.stringify(OUTPUT) }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 50, noCache: 50, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 7, text: 7, reasoning: undefined },
          },
          response: {
            modelId: 'fornecedor/modelo-x',
            body: { usage: { server_tool_use_details: { web_search_requests: 1 } } },
          },
          warnings: [],
        }),
    });

    const { outcome, rows } = await runWebStage({
      id: 'openrouter:fornecedor/modelo-x',
      provider: 'openrouter',
      languageModel,
    });

    expect(outcome).toBe('completed_production');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: 'succeeded', costUsd: null });
  });
});

describe('leitura externa de uma etapa', () => {
  it('com fixture, responde sem rede e grava a execução ligada à etapa, com custo zero', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');

    const { outcome, step, rows } = await runWebStage({
      id: 'fixture',
      provider: 'fixture',
      languageModel: fixtureModel(),
    });

    expect(outcome).toBe('completed_production');
    expect(step?.result).toEqual({
      ...(OUTPUT as object),
      pages: [{ url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title }],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stepId: step?.id, outcome: 'succeeded', costUsd: 0 });
    expect(rows[0]?.finishedAt).not.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('soma ao custo dos tokens o das buscas que o provedor informou', async () => {
    let tools: string[] = [];
    const languageModel = new MockLanguageModelV4({
      provider: 'anthropic.messages',
      modelId: 'claude-haiku-5-5',
      doGenerate: (options) => {
        tools = (options.tools ?? []).map((tool) => tool.name);
        return Promise.resolve({
          content: [{ type: 'text', text: JSON.stringify(OUTPUT) }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: {
              total: 5_000,
              noCache: 5_000,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 300, text: 300, reasoning: undefined },
          },
          providerMetadata: {
            anthropic: { usage: { server_tool_use: { web_search_requests: 4 } } },
          },
          response: { modelId: 'claude-haiku-5-5-20261001' },
          warnings: [],
        });
      },
    });

    const { step, rows } = await runWebStage({
      id: DEFAULT_LLM_MODEL,
      provider: 'anthropic',
      languageModel,
    });

    expect(tools.sort()).toEqual(['web_fetch', 'web_search']);
    const tokens = costUsd(DEFAULT_LLM_MODEL, { inputTokens: 5_000, outputTokens: 300 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stepId: step?.id, outcome: 'succeeded' });
    expect(rows[0]?.costUsd).toBeCloseTo(tokens! + 4 * WEB_SEARCH_PRICE_USD.anthropic, 9);
  });
});
