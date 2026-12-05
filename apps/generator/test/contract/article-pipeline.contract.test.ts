import { ProduceArticleRequestSchema, RESEARCH_RECIPE_ID } from '@orakel/generator-contract';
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
import { FIXTURE_PAGE } from '../../src/llm/search.ts';
import { ARTICLE_PIPELINE_ID, RESEARCH_STAGE_ID } from '../../src/pipelines/article.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Pipeline do artigo (platform#1172) no Postgres de verdade, pelo registro real: em modo
// `fixture`, a etapa `research` conclui sem rede com o roteiro e as fontes no resultado gravado,
// e a execução da receita de pesquisa fica ligada à etapa.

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
    log: createExecutionLog(db),
    logger,
    maxAttempts: 3,
    readPublished: () => Promise.reject(new Error('leitura do publicado inesperada')),
    deliverContent: () => Promise.reject(new Error('entrega inesperada')),
    costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
    maxRunning: 2,
    notifyStop: noStopNotice,
    enqueue: () => Promise.resolve(),
  };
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
    expect(outcome).toBe('completed_production');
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
});
