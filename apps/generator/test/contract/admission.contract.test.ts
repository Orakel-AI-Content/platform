import { readFile } from 'node:fs/promises';
import { ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { asc, eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPublishedReader } from '../../src/backoffice/published.ts';
import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { productions } from '../../src/db/schema.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { createExecutionLog } from '../../src/executions.ts';
import { migrateQueue, QUEUE_SCHEMA } from '../../src/jobs/runner.ts';
import { fixtureModel } from '../../src/llm/fixture.ts';
import { singleModel } from '../../src/llm/model.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { EXAMPLE_PIPELINE_ID } from '../../src/pipelines/example.ts';
import { admitQueued } from '../../src/productions/admission.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { fakeContents } from './fake-contents.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleImageModel } from '../../src/llm/image.ts';

// Teto de produções simultâneas (platform#1070) no Postgres de verdade: a produção nasce em
// espera, entra pela admissão até o limite, ocupa a vaga entre as etapas e a libera ao terminar
// (concluída ou parada), para a mais antiga em espera; a partida admite o que couber e as
// admissões concorrentes nunca passam do limite.

const logger = pino({ level: 'silent' });
const LIMIT = 2;
/** Backoffice falso: a etapa `published` lê sempre o snapshot de exemplo. */
const published = await readFile(
  new URL(import.meta.resolve('@orakel/content-model/fixtures/v1/exemplo-a.ndjson')),
  'utf8',
);
const readPublished = createPublishedReader({
  baseUrl: 'http://backoffice-web:3000',
  token: 'token-do-motor-para-o-backoffice-0001',
  fetch: () => Promise.resolve(new Response(published)),
});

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
  pipelineId: EXAMPLE_PIPELINE_ID,
  brief: 'Como podar roseiras no inverno.',
  attachments: [],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
});

function deps(maxRunning = LIMIT): RunStageDeps {
  return {
    db,
    models: singleModel({ id: 'fixture', provider: 'fixture', languageModel: fixtureModel() }),
    imageModels: singleImageModel(fixtureImageModel()),
    log: createExecutionLog(db),
    logger,
    readPublished,
    deliverContent: fakeContents(
      'http://backoffice-web:3000',
      'token-do-motor-para-o-backoffice-0001',
    ).deliverContent,
    deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
    storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
    costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
    bodyImagesMax: 2,
    maxRunning,
    maxAttempts: 3,
    notifyStop: noStopNotice,
  };
}

async function start(maxRunning = LIMIT): Promise<number> {
  const started = await startProduction(db, request, { maxRunning, maxAttempts: 3 });
  if (!started.ok) throw new Error('produção não iniciada');
  return Number(started.productionId);
}

/** Estado de cada produção, em ordem de chegada. */
async function states() {
  return db
    .select({ id: productions.id, state: productions.state })
    .from(productions)
    .orderBy(asc(productions.id));
}

async function idsIn(state: 'queued' | 'running') {
  return (await states()).filter((row) => row.state === state).map((row) => row.id);
}

/** Chaves dos jobs pendentes da fila do motor. */
async function jobKeys() {
  const { rows } = await temp.pool.query<{ key: string }>(
    `select key from "${QUEUE_SCHEMA}"._private_jobs order by id`,
  );
  return rows.map((row) => row.key);
}

/** Roda as etapas do pipeline de exemplo até concluir a produção. */
async function complete(id: number) {
  for (const stage of ['brief', 'published', 'intro', 'assemble', 'deliver']) {
    await runStage(deps(), { productionId: id, stage });
  }
}

describe('admissão de produções', () => {
  it('com o limite em N e N+2 pedidas, só N entram em produção; as outras esperam sem job', async () => {
    const ids = [await start(), await start(), await start(), await start()];

    expect(await idsIn('running')).toEqual(ids.slice(0, LIMIT));
    expect(await idsIn('queued')).toEqual(ids.slice(LIMIT));
    expect(await jobKeys()).toEqual(
      ids.slice(0, LIMIT).map((id) => `production:${String(id)}:brief`),
    );
  });

  it('pedidos simultâneos nunca passam do limite', async () => {
    const started = await Promise.all(
      Array.from({ length: 8 }, () =>
        startProduction(db, request, { maxRunning: LIMIT, maxAttempts: 3 }),
      ),
    );
    expect(started.every((result) => result.ok)).toBe(true);
    expect(await idsIn('running')).toHaveLength(LIMIT);
    expect(await idsIn('queued')).toHaveLength(8 - LIMIT);

    // Admissões concorrentes, sem pedido novo, também não.
    await Promise.all(
      Array.from({ length: 4 }, () =>
        db.transaction((tx) => admitQueued(tx, { maxRunning: LIMIT, maxAttempts: 3 })),
      ),
    );
    expect(await idsIn('running')).toHaveLength(LIMIT);
  });

  it('a produção entre duas etapas continua ocupando a vaga', async () => {
    const [first, second] = [await start(), await start()];
    await runStage(deps(), { productionId: first, stage: 'brief' });
    await runStage(deps(), { productionId: second, stage: 'brief' });

    const third = await start();
    expect(await idsIn('running')).toEqual([first, second]);
    expect(await idsIn('queued')).toEqual([third]);
  });

  it('a concluída libera a vaga para a mais antiga em espera, com a primeira etapa na fila', async () => {
    const [first, , third, fourth] = [await start(), await start(), await start(), await start()];

    await complete(first);

    expect((await states()).find((row) => row.id === first)?.state).toBe('completed');
    expect(await idsIn('queued')).toEqual([fourth]);
    expect(await idsIn('running')).toContain(third);
    expect(await jobKeys()).toContain(`production:${String(third)}:brief`);
    expect(await jobKeys()).not.toContain(`production:${String(fourth)}:brief`);
  });

  it('a parada, que admite na transação que a encerra, libera a vaga do mesmo jeito', async () => {
    const [first, , third] = [await start(), await start(), await start()];

    await db.transaction(async (tx) => {
      await tx
        .update(productions)
        .set({ state: 'stopped', stopReason: 'stalled', finishedAt: sql`now()` })
        .where(eq(productions.id, first));
      expect(await admitQueued(tx, { maxRunning: LIMIT, maxAttempts: 3 })).toEqual([third]);
    });

    expect(await idsIn('running')).toContain(third);
    expect(await idsIn('queued')).toEqual([]);
  });

  it('depois de uma queda, a admissão da partida respeita as que já estavam em produção', async () => {
    const ids = [await start(), await start(), await start(), await start()];

    // As `running` sobrevivem à queda; a partida não admite ninguém além delas.
    const atBoot = await db.transaction((tx) =>
      admitQueued(tx, { maxRunning: LIMIT, maxAttempts: 3 }),
    );
    expect(atBoot).toEqual([]);
    expect(await idsIn('running')).toEqual(ids.slice(0, LIMIT));

    // Limite maior na versão nova: a partida admite a mais antiga em espera.
    const raised = await db.transaction((tx) =>
      admitQueued(tx, { maxRunning: LIMIT + 1, maxAttempts: 3 }),
    );
    expect(raised).toEqual([ids[LIMIT]]);
    expect(await idsIn('queued')).toEqual([ids[LIMIT + 1]]);
  });
});
