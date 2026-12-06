import {
  CORRECT_RECIPE_ID,
  CORRECTION_PIPELINE_ID,
  ProduceArticleRequestSchema,
} from '@orakel/generator-contract';
import { eq } from 'drizzle-orm';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productionSteps } from '../../src/db/schema.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { createExecutionLog } from '../../src/executions.ts';
import { migrateQueue } from '../../src/jobs/runner.ts';
import { FIXTURE_RECIPE_OUTPUTS, fixtureModel } from '../../src/llm/fixture.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleModel } from '../../src/llm/model.ts';
import { CORRECT_STAGE_ID } from '../../src/pipelines/correction.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import type { ArticleCorrectOutput } from '../../src/recipes/article-correct.ts';
import { IMAGE_BLOCK, RETURNED_VERSION } from '../../src/testing/correction-version.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Pipeline de correção (platform#1188) no Postgres de verdade, pelo registro real: em modo
// `fixture`, a etapa `correct` conclui sem rede com o artigo corrigido no resultado gravado, a
// imagem da versão devolvida na mesma posição e a execução da receita ligada à etapa.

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

function deps(): RunStageDeps {
  return {
    db,
    models: singleModel({ id: 'fixture', provider: 'fixture', languageModel: fixtureModel() }),
    imageModel: fixtureImageModel(),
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
  };
}

describe('pipeline de correção em modo fixture', () => {
  it('a etapa correct grava o artigo corrigido, com a imagem na posição e o resto da versão', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const request = ProduceArticleRequestSchema.parse({
      siteId: 'jardim',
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
    const productionId = Number(started.productionId);

    const outcome = await runStage(deps(), { productionId, stage: CORRECT_STAGE_ID });

    const [step] = await db
      .select()
      .from(productionSteps)
      .where(eq(productionSteps.productionId, productionId));
    const rows = await db.select().from(executions);
    const fixture = FIXTURE_RECIPE_OUTPUTS[CORRECT_RECIPE_ID] as ArticleCorrectOutput;
    expect(outcome).toBe('completed_production');
    expect(step?.result).toEqual({
      ...RETURNED_VERSION,
      title: fixture.title,
      description: fixture.description,
      blocks: [fixture.blocks[0], IMAGE_BLOCK],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stepId: step?.id,
      outcome: 'succeeded',
      recipeId: CORRECT_RECIPE_ID,
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});
