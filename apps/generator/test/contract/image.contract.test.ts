import { ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { asc, eq } from 'drizzle-orm';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productions, productionSteps } from '../../src/db/schema.ts';
import { createExecutionLog } from '../../src/executions.ts';
import { migrateQueue } from '../../src/jobs/runner.ts';
import { fixtureModel } from '../../src/llm/fixture.ts';
import { IMAGE_EXECUTION_REF } from '../../src/llm/generate-image.ts';
import { fixtureImageModel, FIXTURE_IMAGE_MEDIA_TYPE } from '../../src/llm/image-fixture.ts';
import {
  ImageProviderError,
  resolveImageModel,
  settingsImageModel,
  singleImageModel,
  type ImageAspectRatio,
  type ImageModelSource,
  type ImageRequest,
  type ResolvedImageModel,
} from '../../src/llm/image.ts';
import { singleModel } from '../../src/llm/model.ts';
import type { Pipeline } from '../../src/pipelines/pipeline.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import {
  costCeilingExceeded,
  runStage,
  type RunStageDeps,
} from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { toRun } from '../../src/routes/runs.ts';
import { createSettingsStore, type SettingsToSave } from '../../src/settings.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Geração de imagem de uma etapa (platform#1195) no Postgres de verdade: a etapa que chama o
// `generateImage` do contexto abre e fecha uma linha em generator.executions, ligada à etapa,
// com o custo por imagem, que entra no teto de custo da produção. Pipeline de teste no lugar do
// registro (nenhum pipeline real gera imagem ainda: platform#1201).

const PRICED_MODEL = 'teste:imagem';
const PRICE_PER_IMAGE = 0.6;

vi.mock(import('../../src/pricing.ts'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    IMAGE_PRICE_USD: { ...original.IMAGE_PRICE_USD, 'teste:imagem': 0.6 },
  };
});

const IMAGE_PIPELINE_ID = 'imagem';
/** A proporção que a etapa de teste pede; `undefined` é a chamada sem opções, como antes. */
let stageAspectRatio: ImageAspectRatio | undefined;
const imagePipeline: Pipeline = {
  id: IMAGE_PIPELINE_ID,
  stages: [
    {
      id: 'cover',
      run: async ({ generateImage }) => {
        const image =
          stageAspectRatio === undefined
            ? await generateImage('Uma roseira podada no inverno')
            : await generateImage('Uma roseira podada no inverno', {
                aspectRatio: stageAspectRatio,
              });
        return {
          mediaType: image.mediaType,
          signature: [...image.bytes.subarray(0, 8)],
        };
      },
    },
    { id: 'after', run: () => Promise.resolve({ ok: true }) },
  ],
};

vi.mock('../../src/pipelines/registry.ts', () => ({
  getPipeline: (pipelineId: string) =>
    pipelineId === IMAGE_PIPELINE_ID
      ? { ok: true, pipeline: imagePipeline }
      : { ok: false, pipelineId },
}));

const logger = pino({ level: 'silent' });
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CEILING_USD = 1;

let temp: TempDatabase;
let db: Db;
beforeEach(async () => {
  stageAspectRatio = undefined;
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
  pipelineId: IMAGE_PIPELINE_ID,
  brief: 'Como podar roseiras no inverno.',
  attachments: [],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
  extraInstructions: 'Tom leve.',
});

function deps(images: ResolvedImageModel | ImageModelSource): RunStageDeps {
  return {
    db,
    models: singleModel({ id: 'fixture', provider: 'fixture', languageModel: fixtureModel() }),
    imageModels: 'current' in images ? images : singleImageModel(images),
    log: createExecutionLog(db),
    logger,
    maxAttempts: 3,
    readPublished: () => Promise.reject(new Error('leitura do publicado inesperada')),
    deliverContent: () => Promise.reject(new Error('entrega inesperada')),
    deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
    storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
    costCeilingUsd: CEILING_USD,
    bodyImagesMax: 2,
    maxRunning: 2,
    notifyStop: noStopNotice,
    enqueue: () => Promise.resolve(),
  };
}

/** Modelo de imagem cobrado, que devolve as imagens do fixture. */
function pricedModel(images: number): ResolvedImageModel {
  const fixture = fixtureImageModel();
  return {
    id: PRICED_MODEL,
    provider: 'fixture',
    generate: async (call) => {
      const response = await fixture.generate(call);
      const image = response.images[0];
      if (image === undefined) throw new Error('fixture sem imagem');
      return { images: Array.from({ length: images }, () => image), modelId: PRICED_MODEL };
    },
  };
}

async function start(): Promise<number> {
  const started = await startProduction(db, request, { maxAttempts: 3, maxRunning: 2 });
  if (!started.ok) throw new Error('produção não iniciada');
  return Number(started.productionId);
}

async function stepsOf(productionId: number) {
  return db
    .select()
    .from(productionSteps)
    .where(eq(productionSteps.productionId, productionId))
    .orderBy(asc(productionSteps.id));
}

describe('geração de imagem de uma etapa', () => {
  it('em fixture, devolve um PNG e grava a execução succeeded ligada à etapa, com custo zero', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const productionId = await start();

    const outcome = await runStage(deps(fixtureImageModel()), { productionId, stage: 'cover' });

    expect(outcome).toBe('completed_stage');
    const [step] = await stepsOf(productionId);
    expect(step?.result).toEqual({
      mediaType: FIXTURE_IMAGE_MEDIA_TYPE,
      signature: PNG_SIGNATURE,
    });
    const rows = await db.select().from(executions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stepId: step?.id,
      siteId: 'jardim',
      recipeId: IMAGE_EXECUTION_REF.id,
      recipeVersion: IMAGE_EXECUTION_REF.version,
      model: 'fixture',
      inputTokens: null,
      outputTokens: null,
      outcome: 'succeeded',
      costUsd: 0,
    });
    expect(rows[0]?.finishedAt).not.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('a linha da execução de imagem passa pelo toRun da consulta de execuções', async () => {
    const productionId = await start();
    await runStage(deps(fixtureImageModel()), { productionId, stage: 'cover' });

    const [row] = await db.select().from(executions);
    if (row === undefined) throw new Error('execução ausente');

    expect(toRun(row)).toMatchObject({
      source: { siteId: 'jardim' },
      recipe: IMAGE_EXECUTION_REF,
      inputs: { mode: 'generate', extraInstructions: 'Tom leve.' },
      model: 'fixture',
      usage: { inputTokens: 0, outputTokens: 0 },
      costUsd: 0,
      outcome: { status: 'succeeded' },
    });
  });

  it('o custo por imagem entra no teto: a produção que passou dele para antes da etapa seguinte', async () => {
    const productionId = await start();

    expect(await runStage(deps(pricedModel(2)), { productionId, stage: 'cover' })).toBe(
      'completed_stage',
    );

    const [row] = await db.select().from(executions);
    expect(row).toMatchObject({ model: PRICED_MODEL, costUsd: 2 * PRICE_PER_IMAGE });
    expect(await costCeilingExceeded(db, productionId, CEILING_USD)).toBe(true);
    expect(await runStage(deps(pricedModel(2)), { productionId, stage: 'after' })).toBe(
      'stopped_cost_ceiling',
    );
    const [production] = await db
      .select()
      .from(productions)
      .where(eq(productions.id, productionId));
    expect(production).toMatchObject({ state: 'stopped', stopReason: 'cost_ceiling' });
  });

  it('a proporção pedida pela etapa chega ao provedor, com o mesmo preço por imagem', async () => {
    const productionId = await start();
    const requests: ImageRequest[] = [];
    const priced = pricedModel(1);
    const recording: ResolvedImageModel = {
      ...priced,
      generate: (call) => {
        requests.push(call);
        return priced.generate(call);
      },
    };
    stageAspectRatio = '16:9';

    expect(await runStage(deps(recording), { productionId, stage: 'cover' })).toBe(
      'completed_stage',
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      prompt: 'Uma roseira podada no inverno',
      aspectRatio: '16:9',
    });
    const [row] = await db.select().from(executions);
    expect(row).toMatchObject({ outcome: 'succeeded', costUsd: PRICE_PER_IMAGE });
  });

  it('sem proporção na etapa, o pedido ao provedor não leva proporção', async () => {
    const productionId = await start();
    const requests: ImageRequest[] = [];
    const fixture = fixtureImageModel();
    const recording: ResolvedImageModel = {
      ...fixture,
      generate: (call) => {
        requests.push(call);
        return fixture.generate(call);
      },
    };

    await runStage(deps(recording), { productionId, stage: 'cover' });

    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toHaveProperty('aspectRatio');
  });

  it('falha do provedor falha a etapa e fecha a execução failed, ligada à etapa', async () => {
    const productionId = await start();
    const refusing: ResolvedImageModel = {
      id: PRICED_MODEL,
      provider: 'fixture',
      generate: () => Promise.reject(new ImageProviderError(503)),
    };

    await expect(runStage(deps(refusing), { productionId, stage: 'cover' })).rejects.toThrow(
      'Imagem: O provedor de imagem recusou a chamada (503)',
    );

    const [step] = await stepsOf(productionId);
    expect(step?.finishedAt).toBeNull();
    const rows = await db.select().from(executions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stepId: step?.id,
      outcome: 'failed',
      failureReason: 'provider_error',
      costUsd: null,
    });
  });
});

describe('modelo de imagem em vigor numa etapa (platform#1275)', () => {
  const FLUX = 'openrouter:black-forest-labs/flux-3-1-image';
  const GEMINI = 'google:gemini-nano-banana-2.1';

  const choice = (image: SettingsToSave['image']): SettingsToSave => ({
    provider: 'anthropic',
    defaultModel: 'anthropic:claude-sonnet-5-5',
    recipeModels: {},
    ...(image === undefined ? {} : { image }),
    savedBy: 'admin@orakel.test',
    savedAt: new Date('2026-12-08T12:00:00Z'),
  });
  /** Resolve sem rede: o id salvo com o PNG do fixture por baixo. */
  const offline = (id: string): ResolvedImageModel => {
    const fixture = fixtureImageModel();
    return {
      id,
      provider: 'openrouter',
      generate: async (call) => ({ ...(await fixture.generate(call)), modelId: id }),
    };
  };

  it('sem escolha de imagem salva, vale o IMAGE_MODEL da instalação', async () => {
    const store = createSettingsStore(db);
    await store.save(choice(undefined));
    const productionId = await start();

    await runStage(deps(settingsImageModel(store, fixtureImageModel(), offline)), {
      productionId,
      stage: 'cover',
    });

    const [row] = await db.select().from(executions);
    expect(row).toMatchObject({ model: 'fixture', outcome: 'succeeded' });
  });

  it('depois de salvar outro modelo, a imagem seguinte registra o novo, com as mesmas dependências', async () => {
    const store = createSettingsStore(db);
    const stageDeps = deps(settingsImageModel(store, fixtureImageModel(), offline));
    const first = await start();
    await runStage(stageDeps, { productionId: first, stage: 'cover' });

    await store.save(choice({ provider: 'openrouter', model: FLUX }));
    const second = await start();
    await runStage(stageDeps, { productionId: second, stage: 'cover' });

    const rows = await db.select().from(executions).orderBy(asc(executions.id));
    expect(rows.map(({ model, outcome }) => ({ model, outcome }))).toEqual([
      { model: 'fixture', outcome: 'succeeded' },
      { model: FLUX, outcome: 'succeeded' },
    ]);
  });

  it('trocar o modelo com a produção em curso não refaz a imagem nem cria execução da etapa concluída', async () => {
    const store = createSettingsStore(db);
    const stageDeps = deps(settingsImageModel(store, fixtureImageModel(), offline));
    const productionId = await start();
    await runStage(stageDeps, { productionId, stage: 'cover' });

    await store.save(choice({ provider: 'openrouter', model: FLUX }));

    expect(await runStage(stageDeps, { productionId, stage: 'cover' })).toBe(
      'skipped_finished_stage',
    );
    expect(await runStage(stageDeps, { productionId, stage: 'after' })).toBe(
      'completed_production',
    );
    const rows = await db.select().from(executions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ model: 'fixture' });
  });

  it('com o provedor em vigor sem chave, a imagem falha com o erro que o nomeia, sem rede nem custo', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const store = createSettingsStore(db);
    await store.save(choice({ provider: 'google', model: GEMINI }));
    const images = settingsImageModel(store, fixtureImageModel(), (id) =>
      resolveImageModel(id, { openrouter: 'chave-do-openrouter' }),
    );
    const productionId = await start();

    await expect(runStage(deps(images), { productionId, stage: 'cover' })).rejects.toThrow(
      'Imagem: O provedor de imagem google está sem chave no motor (IMAGE_API_KEY)',
    );

    const [step] = await stepsOf(productionId);
    const rows = await db.select().from(executions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stepId: step?.id,
      model: GEMINI,
      outcome: 'failed',
      failureReason: 'provider_key_missing',
      costUsd: null,
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('com a configuração ilegível, a imagem falha antes de abrir a execução', async () => {
    const images = settingsImageModel(
      { read: () => Promise.reject(new Error('banco fora')) },
      fixtureImageModel(),
      offline,
    );
    const productionId = await start();

    await expect(runStage(deps(images), { productionId, stage: 'cover' })).rejects.toThrow(
      'Imagem: Não foi possível ler a configuração do provedor de imagem',
    );
    expect(await db.select().from(executions)).toHaveLength(0);
  });
});
