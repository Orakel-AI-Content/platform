import { readFile } from 'node:fs/promises';
import { BlockSchema, ContentSchema } from '@orakel/content-model/v1';
import {
  ArticleAssessmentSchema,
  ASSESS_RECIPE_ID,
  IMAGE_PLAN_RECIPE_ID,
  type ImagePlanRecipeOutput,
  ProduceArticleRequestSchema,
  RESEARCH_RECIPE_ID,
  ResearchOutlineSchema,
  SEO_RECIPE_ID,
  WRITE_RECIPE_ID,
} from '@orakel/generator-contract';
import { and, eq } from 'drizzle-orm';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPublishedReader } from '../../src/backoffice/published.ts';
import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productions, productionSteps } from '../../src/db/schema.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { createExecutionLog } from '../../src/executions.ts';
import { migrateQueue } from '../../src/jobs/runner.ts';
import { FIXTURE_RECIPE_OUTPUTS, fixtureModel } from '../../src/llm/fixture.ts';
import { IMAGE_EXECUTION_REF } from '../../src/llm/generate-image.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import {
  resolveImageModel,
  settingsImageModel,
  singleImageModel,
  type ImageModelSource,
} from '../../src/llm/image.ts';
import { createSettingsStore } from '../../src/settings.ts';
import { singleModel } from '../../src/llm/model.ts';
import { FIXTURE_PAGE } from '../../src/llm/search.ts';
import {
  ARTICLE_PIPELINE_ID,
  ASSESS_STAGE_ID,
  DELIVER_STAGE_ID,
  IMAGE_PLAN_STAGE_ID,
  IMAGES_STAGE_ID,
  ImagesResultSchema,
  RESEARCH_STAGE_ID,
  SEO_STAGE_ID,
  WRITE_STAGE_ID,
} from '../../src/pipelines/article.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { deliveryKeyOf, runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { getArticleCost } from '../../src/routes/runs.ts';
import {
  fakeContents,
  fakeMediaUploads,
  type ContentsCall,
  type MediaUploadOutcome,
} from './fake-contents.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Pipeline do artigo (platform#1172, platform#1173, platform#1174, platform#1200, platform#1182)
// no Postgres de verdade, pelo registro real: em modo `fixture`, a etapa `research` conclui sem
// rede com o roteiro e as fontes no resultado gravado, a `write`, com o corpo em blocos válidos
// pelo modelo de conteúdo, a `seo`, com título e descrição nos limites e ids de taxonomias do site
// lido, a `image-plan`, com a capa e as imagens do corpo em posições do artigo escrito, a `images`
// (platform#1201), com a capa e as imagens do corpo guardadas como mídia do site (armazenamento em
// memória e Backoffice simulado), e a `assess`, com a avaliação; a execução de cada receita e de
// cada imagem fica ligada à sua etapa. A `deliver` (platform#1175) fecha a produção com o artigo
// entregue à rota interna do Backoffice (simulada), "em revisão", com a avaliação gravada pela
// `assess` no mesmo pedido (platform#1184), e o `contentId` na produção.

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
      profile: {
        theme_audience: 'Quem cuida de jardim',
        editorial_style: 'Didático',
        visual_style: 'Fotos claras, com luz natural.',
      },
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
      // A etapa grava só o roteiro, sem os endereços que o modelo listou (platform#1303).
      outline: ResearchOutlineSchema.parse(FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID]),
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
    expect(outcome).toBe('completed_stage');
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

  /** Produção `article` com o bloco de imagem no site, rodada até a etapa `image-plan`. */
  async function untilImages(): Promise<number> {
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
    for (const stage of [RESEARCH_STAGE_ID, WRITE_STAGE_ID, SEO_STAGE_ID, IMAGE_PLAN_STAGE_ID]) {
      await runStage(deps({ readPublished }), { productionId, stage });
    }
    return productionId;
  }

  async function stepOf(productionId: number, stage: string) {
    const [step] = await db
      .select()
      .from(productionSteps)
      .where(and(eq(productionSteps.productionId, productionId), eq(productionSteps.step, stage)));
    if (step === undefined) throw new Error(`etapa ${stage} ausente`);
    return step;
  }

  it('a etapa images, depois da image-plan, guarda a capa e as imagens do corpo do plano como mídia, sem rede', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const uploads = fakeMediaUploads('http://backoffice-web:3000', 'token-do-motor-0001');
    const productionId = await untilImages();

    const outcome = await runStage(deps({ storeImage: uploads.storeImage }), {
      productionId,
      stage: IMAGES_STAGE_ID,
    });

    const plan = (await stepOf(productionId, IMAGE_PLAN_STAGE_ID)).result as ImagePlanRecipeOutput;
    const step = await stepOf(productionId, IMAGES_STAGE_ID);
    const result = ImagesResultSchema.parse(step.result);
    expect(outcome).toBe('completed_stage');
    expect(plan.bodyImages.length).toBeGreaterThan(0);
    expect(result.cover).toEqual({ mediaId: expect.any(Number) as number, alt: plan.cover.alt });
    expect(result.bodyImages).toEqual(
      plan.bodyImages.map(({ alt, afterBlock }) => ({
        mediaId: expect.any(Number) as number,
        alt,
        afterBlock,
      })),
    );
    expect(result.failures).toEqual([]);
    const images = (await db.select().from(executions)).filter(
      (row) => row.recipeId === IMAGE_EXECUTION_REF.id,
    );
    expect(images).toHaveLength(1 + plan.bodyImages.length);
    for (const row of images) expect(row).toMatchObject({ stepId: step.id, outcome: 'succeeded' });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('a etapa images conclui sem nenhuma imagem quando a guarda é recusada, com as falhas anotadas', async () => {
    const uploads = fakeMediaUploads('http://backoffice-web:3000', 'token-do-motor-0001', {
      outcome: () => ({ status: 'recusada', reason: 'Imagem corrompida' }),
    });
    const productionId = await untilImages();

    const outcome = await runStage(deps({ storeImage: uploads.storeImage }), {
      productionId,
      stage: IMAGES_STAGE_ID,
    });

    const plan = (await stepOf(productionId, IMAGE_PLAN_STAGE_ID)).result as ImagePlanRecipeOutput;
    const result = ImagesResultSchema.parse((await stepOf(productionId, IMAGES_STAGE_ID)).result);
    expect(outcome).toBe('completed_stage');
    expect(result.cover).toBeNull();
    expect(result.bodyImages).toEqual([]);
    expect(result.failures.map(({ image }) => image)).toEqual([
      'cover',
      ...plan.bodyImages.map(({ afterBlock }) => afterBlock),
    ]);
    for (const { message } of result.failures) expect(message).toContain('Imagem corrompida');
  });

  it('a etapa assess, depois da image-plan, grava a avaliação e segue para a entrega, sem rede', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const readPublished = await exampleSnapshot();
    const request = ProduceArticleRequestSchema.parse({
      siteId: 'exemplo-a',
      pipelineId: ARTICLE_PIPELINE_ID,
      brief: 'Como podar roseiras no inverno.',
      blockTypes: ['text'],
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
    await runStage(deps(), { productionId, stage: IMAGE_PLAN_STAGE_ID });
    const outcome = await runStage(deps({ readPublished }), {
      productionId,
      stage: ASSESS_STAGE_ID,
    });

    const steps = await db
      .select()
      .from(productionSteps)
      .where(eq(productionSteps.productionId, productionId));
    const assess = steps.find((row) => row.step === ASSESS_STAGE_ID);
    const rows = await db.select().from(executions);
    expect(outcome).toBe('completed_stage');
    expect(assess?.result).toEqual({ assessment: FIXTURE_RECIPE_OUTPUTS[ASSESS_RECIPE_ID] });
    expect(rows.find((row) => row.recipeId === ASSESS_RECIPE_ID)).toMatchObject({
      stepId: assess?.id,
      outcome: 'succeeded',
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});

describe('entrega do artigo do pipeline article', () => {
  const BACKOFFICE_URL = 'http://backoffice-web:3000';
  const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';
  const writtenTitle = (FIXTURE_RECIPE_OUTPUTS[WRITE_RECIPE_ID] as { title: string }).title;

  /**
   * Produção `article` no site de exemplo, rodada até a etapa `assess`, pronta para a entrega. Por
   * padrão, o site não exibe o bloco `image` e toda imagem é guardada.
   */
  async function untilDeliver(
    readPublished: RunStageDeps['readPublished'],
    options: {
      blockTypes?: string[];
      mediaOutcome?: (uploadKey: string) => MediaUploadOutcome;
      imageModels?: ImageModelSource;
    } = {},
  ): Promise<number> {
    const request = ProduceArticleRequestSchema.parse({
      siteId: 'exemplo-a',
      pipelineId: ARTICLE_PIPELINE_ID,
      brief: 'Como podar roseiras no inverno.',
      blockTypes: options.blockTypes ?? ['text', 'faq'],
      authorId: 12,
      profile: {
        theme_audience: 'Quem cuida de jardim',
        editorial_style: 'Didático',
        visual_style: 'Fotos claras, com luz natural.',
      },
    });
    const started = await startProduction(db, request, { maxAttempts: 3, maxRunning: 2 });
    if (!started.ok) throw new Error('produção não iniciada');
    const productionId = Number(started.productionId);
    const uploads = fakeMediaUploads(
      BACKOFFICE_URL,
      GENERATOR_TOKEN,
      options.mediaOutcome === undefined ? {} : { outcome: options.mediaOutcome },
    );
    for (const stage of [
      RESEARCH_STAGE_ID,
      WRITE_STAGE_ID,
      SEO_STAGE_ID,
      IMAGE_PLAN_STAGE_ID,
      IMAGES_STAGE_ID,
      ASSESS_STAGE_ID,
    ]) {
      await runStage(
        deps({
          readPublished,
          storeImage: uploads.storeImage,
          ...(options.imageModels === undefined ? {} : { imageModels: options.imageModels }),
        }),
        { productionId, stage },
      );
    }
    return productionId;
  }

  /** O resultado que a etapa `images` gravou para a produção. */
  async function storedImages(id: number) {
    const [step] = await db
      .select()
      .from(productionSteps)
      .where(and(eq(productionSteps.productionId, id), eq(productionSteps.step, IMAGES_STAGE_ID)));
    return ImagesResultSchema.parse(step?.result);
  }

  /** A avaliação que a etapa `assess` gravou para a produção. */
  async function assessed(id: number) {
    const [step] = await db
      .select()
      .from(productionSteps)
      .where(and(eq(productionSteps.productionId, id), eq(productionSteps.step, ASSESS_STAGE_ID)));
    return ArticleAssessmentSchema.parse((step?.result as { assessment?: unknown }).assessment);
  }

  async function production(id: number) {
    const [row] = await db.select().from(productions).where(eq(productions.id, id));
    if (row === undefined) throw new Error(`produção ${String(id)} ausente`);
    return row;
  }

  /** Recusa, como o Backoffice, o slug que outra entrega do site já usa. */
  function uniqueSlugs() {
    const taken = new Map<string, string>();
    return (call: ContentsCall): Response | undefined => {
      const slug = String(call.body.content.slug);
      const owner = taken.get(slug);
      if (owner !== undefined && owner !== call.body.deliveryKey) {
        return Response.json(
          {
            title: 'Conteúdo inválido',
            issues: [{ code: 'content.slug_in_use', message: 'Slug em uso', path: ['slug'] }],
          },
          { status: 422 },
        );
      }
      taken.set(slug, call.body.deliveryKey);
      return undefined;
    };
  }

  it('a produção conclui com o artigo entregue e o contentId, sem chamada paga na entrega', async () => {
    const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
    const id = await untilDeliver(await exampleSnapshot());
    const paid = (await db.select().from(executions)).length;

    const outcome = await runStage(deps({ deliverContent: contents.deliverContent }), {
      productionId: id,
      stage: DELIVER_STAGE_ID,
    });

    expect(outcome).toBe('completed_production');
    expect(await production(id)).toMatchObject({ state: 'completed', contentId: 101 });
    expect(await db.select().from(executions)).toHaveLength(paid);
    expect(contents.calls).toHaveLength(1);
    const { body } = contents.calls[0] as ContentsCall;
    expect(body.siteId).toBe('exemplo-a');
    expect(body.deliveryKey).toBe(deliveryKeyOf(id));
    expect(body.assessment).toEqual(await assessed(id));
    const content = ContentSchema.parse({ id: 101, ...body.content });
    expect(content.kind).toBe('article');
    expect(content.title).toBe(writtenTitle);
    expect(content.authorIds).toEqual([12]);
    // exemplo-a: categoria 1 (Guias) e tag 2 (Iniciantes), escolhidas pela etapa `seo`.
    expect(content.taxonomyIds).toEqual([1, 2]);
    expect(content.seo?.title).toBeTruthy();
    expect(content.seo?.description).toBeTruthy();
    expect(content.blocks.map((block) => block.n)).toEqual(content.blocks.map((_, i) => i + 1));
    // Sem o bloco `image` no site: a capa guardada entra, e nenhum bloco de imagem.
    const { cover } = await storedImages(id);
    expect(cover).not.toBeNull();
    expect(content.coverMediaId).toBe(cover?.mediaId);
    expect(content.coverAlt).toBe(cover?.alt);
    expect(content.blocks.some((block) => block.type === 'image')).toBe(false);
  });

  it('com o bloco image no site, entrega a capa e cada imagem do corpo depois do bloco do plano', async () => {
    const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
    const id = await untilDeliver(await exampleSnapshot(), { blockTypes: ['text', 'image'] });

    const outcome = await runStage(deps({ deliverContent: contents.deliverContent }), {
      productionId: id,
      stage: DELIVER_STAGE_ID,
    });

    expect(outcome).toBe('completed_production');
    const images = await storedImages(id);
    expect(images.bodyImages.length).toBeGreaterThan(0);
    const { body } = contents.calls[0] as ContentsCall;
    const content = ContentSchema.parse({ id: 101, ...body.content });
    expect(content.coverMediaId).toBe(images.cover?.mediaId);
    expect(content.coverAlt).toBe(images.cover?.alt);
    expect(content.blocks.map((block) => block.n)).toEqual(content.blocks.map((_, i) => i + 1));
    const written = content.blocks.filter((block) => block.type !== 'image');
    for (const { mediaId, alt, afterBlock } of images.bodyImages) {
      const at = content.blocks.findIndex(
        (block) => block.type === 'image' && block.mediaId === mediaId,
      );
      // A imagem vem logo depois do bloco escrito de número `afterBlock` (contando só os escritos).
      expect(content.blocks[at]).toMatchObject({ type: 'image', alt });
      expect(content.blocks[at - 1]).toBe(written[afterBlock - 1]);
    }
  });

  it('com a capa recusada na guarda, entrega o artigo sem capa', async () => {
    const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
    const id = await untilDeliver(await exampleSnapshot(), {
      mediaOutcome: () => ({ status: 'recusada', reason: 'Imagem corrompida' }),
    });

    const outcome = await runStage(deps({ deliverContent: contents.deliverContent }), {
      productionId: id,
      stage: DELIVER_STAGE_ID,
    });

    expect(outcome).toBe('completed_production');
    expect((await storedImages(id)).cover).toBeNull();
    const { body } = contents.calls[0] as ContentsCall;
    const content = ContentSchema.parse({ id: 101, ...body.content });
    expect(content.coverMediaId).toBeUndefined();
    expect(content.coverAlt).toBeUndefined();
  });

  it('com o provedor de imagem em vigor sem chave, entrega o artigo sem capa e sem custo de imagem', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const store = createSettingsStore(db);
    await store.save({
      provider: 'anthropic',
      defaultModel: 'anthropic:claude-sonnet-5-5',
      recipeModels: {},
      image: { provider: 'google', model: 'google:gemini-nano-banana-2.1' },
      savedBy: 'admin@orakel.test',
      savedAt: new Date('2026-12-08T12:00:00Z'),
    });
    const imageModels = settingsImageModel(store, fixtureImageModel(), (id) =>
      resolveImageModel(id, { openrouter: 'chave-do-openrouter' }),
    );
    const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
    const id = await untilDeliver(await exampleSnapshot(), { imageModels });

    const outcome = await runStage(deps({ deliverContent: contents.deliverContent }), {
      productionId: id,
      stage: DELIVER_STAGE_ID,
    });

    expect(outcome).toBe('completed_production');
    const images = await storedImages(id);
    expect(images.cover).toBeNull();
    expect(images.failures).toEqual([
      {
        image: 'cover',
        message: 'Imagem: O provedor de imagem google está sem chave no motor (IMAGE_API_KEY)',
      },
    ]);
    const imageRuns = (await db.select().from(executions)).filter(
      (row) => row.recipeId === IMAGE_EXECUTION_REF.id,
    );
    expect(imageRuns).toHaveLength(1);
    expect(imageRuns[0]).toMatchObject({
      outcome: 'failed',
      failureReason: 'provider_key_missing',
      costUsd: null,
    });
    const { body } = contents.calls[0] as ContentsCall;
    expect(ContentSchema.parse({ id: 101, ...body.content }).coverMediaId).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('o custo por etapa do artigo entregue traz a etapa images com a execução da capa', async () => {
    const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
    const id = await untilDeliver(await exampleSnapshot());
    await runStage(deps({ deliverContent: contents.deliverContent }), {
      productionId: id,
      stage: DELIVER_STAGE_ID,
    });

    const cost = await getArticleCost(db, 'exemplo-a', '101');
    if (!cost.ok) throw new Error(cost.message);
    const stages = cost.value.productions[0]?.stages ?? [];
    expect(stages.map(({ stageId }) => stageId)).toEqual([
      RESEARCH_STAGE_ID,
      WRITE_STAGE_ID,
      SEO_STAGE_ID,
      IMAGE_PLAN_STAGE_ID,
      IMAGES_STAGE_ID,
      ASSESS_STAGE_ID,
      DELIVER_STAGE_ID,
    ]);
    // Sem o bloco `image` no site, o plano só tem a capa: uma imagem, com custo conhecido.
    expect(stages.find(({ stageId }) => stageId === IMAGES_STAGE_ID)).toMatchObject({
      runCount: 1,
      unknownCostRunCount: 0,
      knownCostUsd: 0,
    });
  });

  it('repetir a entrega da mesma produção manda a mesma chave e a mesma avaliação e não cria outro conteúdo', async () => {
    const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
    const id = await untilDeliver(await exampleSnapshot());
    // O Backoffice cria o conteúdo (201) e o motor cai antes de gravar a etapa.
    const crashing: RunStageDeps['deliverContent'] = async (delivery) => {
      await contents.deliverContent(delivery);
      throw new Error('motor caiu depois do 201');
    };

    await expect(
      runStage(deps({ deliverContent: crashing }), { productionId: id, stage: DELIVER_STAGE_ID }),
    ).rejects.toThrow('motor caiu');
    expect(await production(id)).toMatchObject({ state: 'running', contentId: null });

    expect(
      await runStage(deps({ deliverContent: contents.deliverContent }), {
        productionId: id,
        stage: DELIVER_STAGE_ID,
      }),
    ).toBe('completed_production');
    expect(contents.calls.map((call) => call.body.deliveryKey)).toEqual([
      deliveryKeyOf(id),
      deliveryKeyOf(id),
    ]);
    const assessment = await assessed(id);
    expect(contents.calls.map((call) => call.body.assessment)).toEqual([assessment, assessment]);
    expect(contents.created.size).toBe(1);
    expect(await production(id)).toMatchObject({ state: 'completed', contentId: 101 });
  });

  it('dois artigos com o mesmo título no mesmo site saem com slugs diferentes', async () => {
    const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN, uniqueSlugs());
    const readPublished = await exampleSnapshot();
    const first = await untilDeliver(readPublished);
    const second = await untilDeliver(readPublished);

    for (const id of [first, second]) {
      await runStage(deps({ deliverContent: contents.deliverContent }), {
        productionId: id,
        stage: DELIVER_STAGE_ID,
      });
    }

    expect((await production(first)).contentId).toBe(101);
    expect((await production(second)).contentId).toBe(102);
    const [slug, refused, suffixed] = contents.calls.map((call) => String(call.body.content.slug));
    expect(contents.calls).toHaveLength(3);
    expect(refused).toBe(slug);
    expect(suffixed).toBe(`${String(slug)}-${String(second)}`);
    expect(contents.calls[2]?.body.deliveryKey).toBe(deliveryKeyOf(second));
    expect(contents.calls[2]?.body.assessment).toEqual(await assessed(second));
  });

  it('conteúdo recusado pelo Backoffice falha a etapa, com os códigos das issues no motivo', async () => {
    const refusing = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN, () =>
      Response.json(
        {
          title: 'Conteúdo inválido',
          issues: [
            { code: 'reference.author_missing', message: writtenTitle, path: ['authorIds', 0] },
            { code: 'content.slug_in_use', message: 'Slug em uso', path: ['slug'] },
          ],
        },
        { status: 422 },
      ),
    );
    const id = await untilDeliver(await exampleSnapshot());

    const failed = runStage(deps({ deliverContent: refusing.deliverContent }), {
      productionId: id,
      stage: DELIVER_STAGE_ID,
    });

    await expect(failed).rejects.toThrow(
      /\(422\): Conteúdo inválido \[reference\.author_missing, content\.slug_in_use\]/,
    );
    const message = await failed.catch((error: unknown) => (error as Error).message);
    expect(message).not.toContain(GENERATOR_TOKEN);
    expect(refusing.calls).toHaveLength(1);
    expect(await production(id)).toMatchObject({ state: 'running', contentId: null });
  });
});
