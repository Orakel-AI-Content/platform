import { readFile } from 'node:fs/promises';
import { BlockSchema } from '@orakel/content-model/v1';
import {
  IMAGE_PLAN_RECIPE_ID,
  type ImagePlanRecipeOutput,
  ProduceArticleRequestSchema,
  RESEARCH_RECIPE_ID,
  SEO_RECIPE_ID,
  WRITE_RECIPE_ID,
} from '@orakel/generator-contract';
import { eq } from 'drizzle-orm';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPublishedReader } from '../../src/backoffice/published.ts';
import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productionSteps } from '../../src/db/schema.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { createExecutionLog } from '../../src/executions.ts';
import { migrateQueue } from '../../src/jobs/runner.ts';
import { FIXTURE_RECIPE_OUTPUTS, fixtureModel } from '../../src/llm/fixture.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleModel } from '../../src/llm/model.ts';
import { FIXTURE_PAGE } from '../../src/llm/search.ts';
import {
  ARTICLE_PIPELINE_ID,
  IMAGE_PLAN_STAGE_ID,
  RESEARCH_STAGE_ID,
  SEO_STAGE_ID,
  WRITE_STAGE_ID,
} from '../../src/pipelines/article.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Pipeline do artigo (platform#1172, platform#1173, platform#1174, platform#1200) no Postgres de
// verdade, pelo registro real: em modo `fixture`, a etapa `research` conclui sem rede com o
// roteiro e as fontes no resultado gravado, a `write`, com o corpo em blocos válidos pelo modelo
// de conteúdo, a `seo`, com título e descrição nos limites e ids de taxonomias do site lido, e a
// `image-plan`, com a capa e as imagens do corpo em posições do artigo escrito; a execução de cada
// receita fica ligada à sua etapa.

const logger = pino({ level: 'silent' });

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

function deps(overrides: Partial<RunStageDeps> = {}): RunStageDeps {
  return {
    db,
    models: singleModel({ id: 'fixture', provider: 'fixture', languageModel: fixtureModel() }),
    imageModel: fixtureImageModel(),
    log: createExecutionLog(db),
    logger,
    maxAttempts: 3,
    readPublished: () => Promise.reject(new Error('leitura do publicado inesperada')),
    deliverContent: () => Promise.reject(new Error('entrega inesperada')),
    storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
    costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
    bodyImagesMax: 2,
    maxRunning: 2,
    notifyStop: noStopNotice,
    enqueue: () => Promise.resolve(),
    ...overrides,
  };
}

/** Leitor do publicado que serve o snapshot de exemplo do modelo de conteúdo, sem rede. */
async function exampleSnapshot(): Promise<RunStageDeps['readPublished']> {
  const body = await readFile(
    new URL(import.meta.resolve('@orakel/content-model/fixtures/v1/exemplo-a.ndjson')),
    'utf8',
  );
  return createPublishedReader({
    baseUrl: 'http://backoffice-web:3000',
    token: 'token-do-motor-para-o-backoffice-0001',
    fetch: () => Promise.resolve(new Response(body)),
  });
}

describe('pipeline do artigo em modo fixture', () => {
  it('a etapa research grava o roteiro e a página consultada, sem rede', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const request = ProduceArticleRequestSchema.parse({
      siteId: 'jardim',
      pipelineId: ARTICLE_PIPELINE_ID,
      brief: 'Como podar roseiras no inverno.',
      attachments: ['Ficha da roseira.'],
      profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
    });
    const started = await startProduction(db, request, { maxAttempts: 3, maxRunning: 2 });
    if (!started.ok) throw new Error('produção não iniciada');
    const productionId = Number(started.productionId);

    const outcome = await runStage(deps(), { productionId, stage: RESEARCH_STAGE_ID });

    const [step] = await db
      .select()
      .from(productionSteps)
      .where(eq(productionSteps.productionId, productionId));
    const rows = await db.select().from(executions);
    expect(outcome).not.toBe('stopped_cost_ceiling');
    expect(step?.result).toEqual({
      outline: FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID],
      sources: [{ url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title }],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stepId: step?.id,
      outcome: 'succeeded',
      recipeId: RESEARCH_RECIPE_ID,
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('a etapa write, depois da research, grava o corpo em blocos válidos, sem rede', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const request = ProduceArticleRequestSchema.parse({
      siteId: 'jardim',
      pipelineId: ARTICLE_PIPELINE_ID,
      brief: 'Como podar roseiras no inverno.',
      blockTypes: ['text', 'image', 'faq'],
      profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
    });
    const started = await startProduction(db, request, { maxAttempts: 3, maxRunning: 2 });
    if (!started.ok) throw new Error('produção não iniciada');
    const productionId = Number(started.productionId);

    await runStage(deps(), { productionId, stage: RESEARCH_STAGE_ID });
    const outcome = await runStage(deps(), { productionId, stage: WRITE_STAGE_ID });

    const steps = await db
      .select()
      .from(productionSteps)
      .where(eq(productionSteps.productionId, productionId));
    const write = steps.find((row) => row.step === WRITE_STAGE_ID);
    const result = write?.result as { title: string; blocks: unknown[] };
    const rows = await db.select().from(executions);
    expect(outcome).not.toBe('stopped_cost_ceiling');
    expect(result.title).toBe((FIXTURE_RECIPE_OUTPUTS[WRITE_RECIPE_ID] as { title: string }).title);
    expect(result.blocks.length).toBeGreaterThan(0);
    for (const block of result.blocks) expect(BlockSchema.safeParse(block).success).toBe(true);
    expect(rows.find((row) => row.recipeId === WRITE_RECIPE_ID)).toMatchObject({
      stepId: write?.id,
      outcome: 'succeeded',
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('a etapa seo, depois da write, grava o SEO nos limites e ids do site lido, sem rede', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const readPublished = await exampleSnapshot();
    const request = ProduceArticleRequestSchema.parse({
      siteId: 'exemplo-a',
      pipelineId: ARTICLE_PIPELINE_ID,
      brief: 'Como podar roseiras no inverno.',
      blockTypes: ['text'],
      profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
    });
    const started = await startProduction(db, request, { maxAttempts: 3, maxRunning: 2 });
    if (!started.ok) throw new Error('produção não iniciada');
    const productionId = Number(started.productionId);

    await runStage(deps(), { productionId, stage: RESEARCH_STAGE_ID });
    await runStage(deps(), { productionId, stage: WRITE_STAGE_ID });
    const outcome = await runStage(deps({ readPublished }), {
      productionId,
      stage: SEO_STAGE_ID,
    });

    const steps = await db
      .select()
      .from(productionSteps)
      .where(eq(productionSteps.productionId, productionId));
    const seo = steps.find((row) => row.step === SEO_STAGE_ID);
    const result = seo?.result as {
      seo: { title: string; description: string };
      categoryIds: number[];
      tagIds: number[];
      suggestions: unknown[];
    };
    const rows = await db.select().from(executions);
    expect(outcome).toBe('completed_stage');
    // exemplo-a: categoria 1 (Guias), tag 2 (Iniciantes) e a série 3, que fica fora.
    expect(result.categoryIds).toEqual([1]);
    expect(result.tagIds).toEqual([2]);
    expect(result.seo.title.length).toBeLessThanOrEqual(60);
    expect(result.seo.description.length).toBeLessThanOrEqual(160);
    expect(result.suggestions.length).toBeGreaterThan(0);
    expect(rows.find((row) => row.recipeId === SEO_RECIPE_ID)).toMatchObject({
      stepId: seo?.id,
      outcome: 'succeeded',
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('a etapa image-plan, depois da seo, grava a capa com texto alternativo, sem rede', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const readPublished = await exampleSnapshot();
    const request = ProduceArticleRequestSchema.parse({
      siteId: 'exemplo-a',
      pipelineId: ARTICLE_PIPELINE_ID,
      brief: 'Como podar roseiras no inverno.',
      blockTypes: ['text', 'image'],
      profile: {
        theme_audience: 'Quem cuida de jardim',
        editorial_style: 'Didático',
        visual_style: 'Fotos claras, com luz natural.',
      },
    });
    const started = await startProduction(db, request, { maxAttempts: 3, maxRunning: 2 });
    if (!started.ok) throw new Error('produção não iniciada');
    const productionId = Number(started.productionId);

    await runStage(deps(), { productionId, stage: RESEARCH_STAGE_ID });
    await runStage(deps(), { productionId, stage: WRITE_STAGE_ID });
    await runStage(deps({ readPublished }), { productionId, stage: SEO_STAGE_ID });
    const outcome = await runStage(deps(), { productionId, stage: IMAGE_PLAN_STAGE_ID });

    const steps = await db
      .select()
      .from(productionSteps)
      .where(eq(productionSteps.productionId, productionId));
    const plan = steps.find((row) => row.step === IMAGE_PLAN_STAGE_ID);
    const write = steps.find((row) => row.step === WRITE_STAGE_ID);
    const result = plan?.result as ImagePlanRecipeOutput;
    const blocks = (write?.result as { blocks: { n: number }[] }).blocks;
    const rows = await db.select().from(executions);
    expect(outcome).toBe('completed_production');
    expect(result.cover.prompt).not.toBe('');
    expect(result.cover.alt).not.toBe('');
    expect(result.bodyImages.length).toBeLessThanOrEqual(2);
    for (const image of result.bodyImages) {
      expect(image.alt).not.toBe('');
      expect(blocks.map(({ n }) => n)).toContain(image.afterBlock);
    }
    expect(rows.find((row) => row.recipeId === IMAGE_PLAN_RECIPE_ID)).toMatchObject({
      stepId: plan?.id,
      outcome: 'succeeded',
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});
