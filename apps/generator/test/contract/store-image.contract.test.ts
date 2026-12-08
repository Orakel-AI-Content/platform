import { Writable } from 'node:stream';
import { ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { asc, eq } from 'drizzle-orm';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { productionSteps } from '../../src/db/schema.ts';
import { createExecutionLog } from '../../src/executions.ts';
import { migrateQueue } from '../../src/jobs/runner.ts';
import { fixtureModel } from '../../src/llm/fixture.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleImageModel } from '../../src/llm/image.ts';
import { singleModel } from '../../src/llm/model.ts';
import type { Pipeline } from '../../src/pipelines/pipeline.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { UploadStoreError } from '../../src/storage/uploads.ts';
import { fakeMediaUploads, type FakeMediaUploads } from './fake-contents.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Guarda da imagem gerada (platform#1199) no Postgres de verdade: a etapa que chama o
// `storeImage` do contexto grava o arquivo no armazenamento (em memória), registra o envio nas
// rotas internas do Backoffice (simuladas) com a mesma chave e espera a mídia ficar pronta, presa
// ao site do pedido. Pipeline de teste no lugar do registro (a etapa real é a `images` do pipeline
// `article`, platform#1201, coberta em article-pipeline.contract.test.ts).

const BACKOFFICE_URL = 'http://backoffice-web:3000';
const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';

const STORE_PIPELINE_ID = 'guarda';
const storePipeline: Pipeline = {
  id: STORE_PIPELINE_ID,
  stages: [
    {
      id: 'cover',
      run: async ({ generateImage, storeImage }) => {
        const image = await generateImage('Uma roseira podada no inverno');
        const { mediaId } = await storeImage(image);
        return { mediaId };
      },
    },
    { id: 'after', run: () => Promise.resolve({ ok: true }) },
  ],
};

vi.mock('../../src/pipelines/registry.ts', () => ({
  getPipeline: (pipelineId: string) =>
    pipelineId === STORE_PIPELINE_ID
      ? { ok: true, pipeline: storePipeline }
      : { ok: false, pipelineId },
}));

let logLines: string[];
let temp: TempDatabase;
let db: Db;
beforeEach(async () => {
  logLines = [];
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  await migrateQueue(temp.pool, pino({ level: 'silent' }));
});
afterEach(async () => {
  await temp.drop();
});

const request = ProduceArticleRequestSchema.parse({
  siteId: 'jardim',
  pipelineId: STORE_PIPELINE_ID,
  brief: 'Como podar roseiras no inverno.',
  attachments: [],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
  extraInstructions: 'Tom leve.',
});

function deps(uploads: FakeMediaUploads): RunStageDeps {
  const logger = pino(
    { level: 'debug' },
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        logLines.push(chunk.toString());
        done();
      },
    }),
  );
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
    storeImage: uploads.storeImage,
    costCeilingUsd: 1,
    bodyImagesMax: 2,
    maxRunning: 2,
    notifyStop: noStopNotice,
    enqueue: () => Promise.resolve(),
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

/** Nenhum segredo nos logs nem na mensagem do erro. */
function expectNoSecret(message = '') {
  for (const text of [...logLines, message]) {
    expect(text).not.toContain(GENERATOR_TOKEN);
  }
}

describe('guarda de imagem de uma etapa', () => {
  it('com a mídia pronta, devolve o id; o arquivo é gravado antes do registro, com a mesma chave e o site do pedido', async () => {
    const uploads = fakeMediaUploads(BACKOFFICE_URL, GENERATOR_TOKEN, {
      outcome: () => ({ status: 'pronta', mediaId: 321 }),
      processingPolls: 2,
    });
    const productionId = await start();

    expect(await runStage(deps(uploads), { productionId, stage: 'cover' })).toBe('completed_stage');

    const [step] = await stepsOf(productionId);
    expect(step?.result).toEqual({ mediaId: 321 });
    const [key] = [...uploads.store.objects.keys()];
    expect(key).toMatch(/^uploads\/jardim\/[0-9a-f-]{36}\.png$/);
    expect(uploads.registered.get(key ?? '')).toEqual({ siteId: 'jardim', polls: 3 });
    const [register, ...polls] = uploads.calls;
    expect(register).toMatchObject({
      method: 'POST',
      authorization: `Bearer ${GENERATOR_TOKEN}`,
      body: { siteId: 'jardim', uploadKey: key },
    });
    expect(polls.map((call) => call.method)).toEqual(['GET', 'GET', 'GET']);
    expectNoSecret();
  });

  it('envio recusado falha a etapa com o motivo da recusa', async () => {
    const uploads = fakeMediaUploads(BACKOFFICE_URL, GENERATOR_TOKEN, {
      outcome: () => ({ status: 'recusada', reason: 'Imagem corrompida' }),
    });
    const productionId = await start();

    const failed = runStage(deps(uploads), { productionId, stage: 'cover' });
    await expect(failed).rejects.toThrow(
      'Envio de mídia do site jardim recusado: Imagem corrompida',
    );

    const [step] = await stepsOf(productionId);
    expect(step?.finishedAt).toBeNull();
    expectNoSecret();
  });

  it('estado que não sai de processando no prazo falha a etapa por prazo', async () => {
    const uploads = fakeMediaUploads(BACKOFFICE_URL, GENERATOR_TOKEN, {
      outcome: () => ({ status: 'processando' }),
      readyTimeoutMs: 3_000,
    });
    const productionId = await start();

    await expect(runStage(deps(uploads), { productionId, stage: 'cover' })).rejects.toThrow(
      /^Envio de mídia do site jardim: prazo de 3000 ms estourado/,
    );
    const [step] = await stepsOf(productionId);
    expect(step?.finishedAt).toBeNull();
  });

  it('token recusado pelo Backoffice falha a etapa sem citar o token', async () => {
    const uploads = fakeMediaUploads(BACKOFFICE_URL, GENERATOR_TOKEN, {
      acceptedToken: 'outro-token-que-o-backoffice-espera',
    });
    const productionId = await start();

    const failed = runStage(deps(uploads), { productionId, stage: 'cover' });
    await expect(failed).rejects.toThrow(
      'Registro do envio de mídia do site jardim recusado (401): Token do gerador inválido',
    );
    const message = await failed.catch((error: unknown) => (error as Error).message);
    expectNoSecret(String(message));
  });

  it('falha do armazenamento falha a etapa sem registrar o envio', async () => {
    const uploads = fakeMediaUploads(BACKOFFICE_URL, GENERATOR_TOKEN);
    uploads.store.failNext(new UploadStoreError('AccessDenied', 403));
    const productionId = await start();

    await expect(runStage(deps(uploads), { productionId, stage: 'cover' })).rejects.toThrow(
      'Gravação da imagem do site jardim: O armazenamento recusou o envio (AccessDenied, HTTP 403)',
    );
    expect(uploads.calls).toHaveLength(0);
    expectNoSecret();
  });
});
