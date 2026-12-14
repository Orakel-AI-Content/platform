import { readFile } from 'node:fs/promises';
import {
  ASSESS_RECIPE_ID,
  CORRECT_RECIPE_ID,
  CORRECTION_PIPELINE_ID,
  ProduceArticleRequestSchema,
} from '@orakel/generator-contract';
import { eq } from 'drizzle-orm';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { createPublishedReader } from '../../src/backoffice/published.ts';
import { executions, productionSteps, productions } from '../../src/db/schema.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { createExecutionLog } from '../../src/executions.ts';
import { migrateQueue } from '../../src/jobs/runner.ts';
import { FIXTURE_RECIPE_OUTPUTS, fixtureModel } from '../../src/llm/fixture.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleImageModel } from '../../src/llm/image.ts';
import { singleModel } from '../../src/llm/model.ts';
import {
  ASSESS_STAGE_ID,
  CORRECT_STAGE_ID,
  DELIVER_STAGE_ID,
} from '../../src/pipelines/correction.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { articleAssessRecipe } from '../../src/recipes/article-assess.ts';
import { IMAGE_BLOCK, RETURNED_VERSION, textBlock } from '../../src/testing/correction-version.ts';
import { fakeVersions } from './fake-contents.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Pipeline de correção (platform#1188, #1189) no Postgres de verdade, pelo registro real: em modo
// `fixture`, a etapa `correct` conclui sem rede com o artigo corrigido no resultado gravado, a
// imagem da versão devolvida na mesma posição e a execução da receita ligada à etapa; a `assess`
// avalia o artigo corrigido com a receita de avaliação do pipeline `article`; e a `deliver` grava a
// versão seguinte pela rota interna de versões (simulada), com a avaliação, e fecha a produção
// com o `contentId`.

const BACKOFFICE_URL = 'http://backoffice-web:3000';
const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';

/** Linhas do log da etapa, para conferir que o token nunca aparece nelas. */
let logLines: string[];
let logger: pino.Logger;

let temp: TempDatabase;
let db: Db;
beforeEach(async () => {
  logLines = [];
  logger = pino({ level: 'debug' }, { write: (line: string) => logLines.push(line) });
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  await migrateQueue(temp.pool, pino({ level: 'silent' }));
});
afterEach(async () => {
  await temp.drop();
});

function deps(overrides: Partial<RunStageDeps> = {}): RunStageDeps {
  return {
    db,
    models: singleModel({ id: 'fixture', provider: 'fixture', languageModel: fixtureModel() }),
    imageModels: singleImageModel(fixtureImageModel()),
    storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
    log: createExecutionLog(db),
    logger,
    maxAttempts: 3,
    readPublished: () => Promise.reject(new Error('leitura do publicado inesperada')),
    deliverContent: () => Promise.reject(new Error('entrega inesperada')),
    deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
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
    baseUrl: BACKOFFICE_URL,
    token: GENERATOR_TOKEN,
    fetch: () => Promise.resolve(new Response(body)),
  });
}

async function start(): Promise<number> {
  const request = ProduceArticleRequestSchema.parse({
    siteId: 'exemplo-a',
    pipelineId: CORRECTION_PIPELINE_ID,
    brief: RETURNED_VERSION.title,
    blockTypes: ['text', 'image', 'faq'],
    profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
    correction: {
      contentId: 12,
      baseVersion: 3,
      comment: 'Reescreva o primeiro parágrafo.',
      version: RETURNED_VERSION,
    },
  });
  const started = await startProduction(db, request, { maxAttempts: 3, maxRunning: 2 });
  if (!started.ok) throw new Error('produção não iniciada');
  return Number(started.productionId);
}

/** Roda a `correct` e a `assess`; devolve a produção pronta para a entrega. */
async function untilDeliver(): Promise<number> {
  const productionId = await start();
  await runStage(deps(), { productionId, stage: CORRECT_STAGE_ID });
  await runStage(deps({ readPublished: await exampleSnapshot() }), {
    productionId,
    stage: ASSESS_STAGE_ID,
  });
  return productionId;
}

async function production(id: number) {
  const [row] = await db.select().from(productions).where(eq(productions.id, id));
  return row;
}

async function stepResult(productionId: number, stage: string) {
  const rows = await db
    .select()
    .from(productionSteps)
    .where(eq(productionSteps.productionId, productionId));
  return rows.find((row) => row.step === stage);
}

// O fixture escreve o bloco 1 em Markdown; a etapa grava o bloco convertido.
const correctedVersion = {
  ...RETURNED_VERSION,
  title: 'Título corrigido de teste do modo fixture',
  description: 'Descrição corrigida de teste do modo fixture.',
  blocks: [textBlock(1, 'Parágrafo corrigido de teste do modo fixture.'), IMAGE_BLOCK],
};

describe('pipeline de correção em modo fixture', () => {
  it('a etapa correct grava o artigo corrigido, com a imagem na posição e o resto da versão', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const productionId = await start();

    const outcome = await runStage(deps(), { productionId, stage: CORRECT_STAGE_ID });

    const step = await stepResult(productionId, CORRECT_STAGE_ID);
    const rows = await db.select().from(executions);
    expect(outcome).toBe('completed_stage');
    expect(step?.result).toEqual(correctedVersion);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stepId: step?.id,
      outcome: 'succeeded',
      recipeId: CORRECT_RECIPE_ID,
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('a produção termina com a versão seguinte em revisão, a avaliação nova e o contentId', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const versions = fakeVersions(BACKOFFICE_URL, GENERATOR_TOKEN);
    const productionId = await untilDeliver();

    const assess = await stepResult(productionId, ASSESS_STAGE_ID);
    const [assessRun] = await db.select().from(executions).where(eq(executions.stepId, assess!.id));
    expect(assess?.result).toEqual({ assessment: FIXTURE_RECIPE_OUTPUTS[ASSESS_RECIPE_ID] });
    // A mesma receita, na mesma versão, que o pipeline `article` chama.
    expect(assessRun).toMatchObject({
      outcome: 'succeeded',
      recipeId: articleAssessRecipe.id,
      recipeVersion: articleAssessRecipe.version,
    });
    expect(articleAssessRecipe.id).toBe(ASSESS_RECIPE_ID);

    const outcome = await runStage(deps({ deliverVersion: versions.deliverVersion }), {
      productionId,
      stage: DELIVER_STAGE_ID,
    });

    expect(outcome).toBe('completed_production');
    expect(versions.calls).toHaveLength(1);
    const [call] = versions.calls;
    expect(call?.method).toBe('POST');
    expect(call?.url.href).toBe(`${BACKOFFICE_URL}/api/internal/v1/contents/12/versions`);
    expect(call?.authorization).toBe(`Bearer ${GENERATOR_TOKEN}`);
    expect(call?.body).toEqual({
      siteId: 'exemplo-a',
      baseVersion: 3,
      content: correctedVersion,
      assessment: FIXTURE_RECIPE_OUTPUTS[ASSESS_RECIPE_ID],
    });
    expect(versions.latest.get('exemplo-a/12')).toBe(4);
    expect((await stepResult(productionId, DELIVER_STAGE_ID))?.result).toEqual({ contentId: 12 });
    expect(await production(productionId)).toMatchObject({ state: 'completed', contentId: 12 });
    // Só as duas receitas são chamadas pagas; a entrega não abre execução.
    expect(await db.select().from(executions)).toHaveLength(2);
    expect(logLines.join('')).not.toContain(GENERATOR_TOKEN);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('se o editor já mexeu no artigo (409), a entrega falha com o motivo de versão-base desatualizada', async () => {
    const versions = fakeVersions(BACKOFFICE_URL, GENERATOR_TOKEN);
    // O editor salvou depois da devolução: a versão mais recente já não é a base do pedido.
    versions.latest.set('exemplo-a/12', 4);
    const productionId = await untilDeliver();

    const failed = runStage(deps({ deliverVersion: versions.deliverVersion }), {
      productionId,
      stage: DELIVER_STAGE_ID,
    });

    await expect(failed).rejects.toThrow(
      /\(409\): versão-base 3 desatualizada \[content\.base_outdated\]/,
    );
    const message = await failed.catch((error: unknown) => (error as Error).message);
    expect(message).not.toContain(GENERATOR_TOKEN);
    expect(logLines.join('')).not.toContain(GENERATOR_TOKEN);
    expect(versions.calls).toHaveLength(1);
    expect(versions.latest.get('exemplo-a/12')).toBe(4);
    expect((await stepResult(productionId, DELIVER_STAGE_ID))?.result).toBeNull();
    expect(await production(productionId)).toMatchObject({ state: 'running', contentId: null });
  });

  it('a repetição da entrega depois de um 201 perdido também falha como versão-base desatualizada', async () => {
    const versions = fakeVersions(BACKOFFICE_URL, GENERATOR_TOKEN);
    const productionId = await untilDeliver();
    const crashing: RunStageDeps['deliverVersion'] = async (delivery) => {
      await versions.deliverVersion(delivery);
      throw new Error('queda depois do 201');
    };
    await expect(
      runStage(deps({ deliverVersion: crashing }), { productionId, stage: DELIVER_STAGE_ID }),
    ).rejects.toThrow('queda depois do 201');

    await expect(
      runStage(deps({ deliverVersion: versions.deliverVersion }), {
        productionId,
        stage: DELIVER_STAGE_ID,
      }),
    ).rejects.toThrow(/versão-base 3 desatualizada/);
    expect(versions.calls).toHaveLength(2);
    expect(versions.latest.get('exemplo-a/12')).toBe(4);
  });
});
