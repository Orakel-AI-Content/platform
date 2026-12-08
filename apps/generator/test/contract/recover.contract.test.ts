import { readFile } from 'node:fs/promises';
import { EXAMPLE_RECIPE_ID, ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { asc, eq } from 'drizzle-orm';
import { quickAddJob, runMigrations } from 'graphile-worker';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productionSteps, productions } from '../../src/db/schema.ts';
import { createPublishedReader } from '../../src/backoffice/published.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { createExecutionLog, type ExecutionLog } from '../../src/executions.ts';
import {
  migrateQueue,
  QUEUE_SCHEMA,
  startQueueRunner,
  type QueueRunner,
} from '../../src/jobs/runner.ts';
import { generatorTasks } from '../../src/jobs/task-list.ts';
import { createSweepStalledTask, SWEEP_STALLED_TASK } from '../../src/jobs/tasks/sweep-stalled.ts';
import { fixtureModel } from '../../src/llm/fixture.ts';
import { singleModel } from '../../src/llm/model.ts';
import { EXAMPLE_PIPELINE_ID } from '../../src/pipelines/example.ts';
import type { StoppedProduction } from '../../src/productions/notify-stop.ts';
import { productionQueue } from '../../src/productions/queue.ts';
import {
  INTERRUPTED_REASON,
  recoverInterruptedProductions,
  stopStalledProductions,
} from '../../src/productions/recover.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { fakeContents } from './fake-contents.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleImageModel } from '../../src/llm/image.ts';

// Recuperação depois de queda (platform#1068) no Postgres de verdade: o processo anterior morreu
// com o job de uma etapa travado e a chamada paga aberta; a partida seguinte fecha a execução,
// solta a trava (sem esperar as horas do Graphile) e a produção termina sem refazer etapa. A
// fila do Backoffice (graphile_worker), no mesmo banco, nunca é tocada. A varredura para a
// produção sem progresso além do prazo.

const logger = pino({ level: 'silent' });
const DEAD_WORKER = 'worker-do-processo-morto';
/** Folga para as produções dos testes nunca esperarem vaga, salvo onde o teste pede. */
const MAX_RUNNING = 10;
const MAX_ATTEMPTS = 3;
// O Backoffice simulado: a etapa `published` lê o snapshot de exemplo, sem rede.
const published = await readFile(
  new URL(import.meta.resolve('@orakel/content-model/fixtures/v1/exemplo-a.ndjson')),
  'utf8',
);
const BACKOFFICE_URL = 'http://backoffice-web:3000';
const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';
const readPublished = createPublishedReader({
  baseUrl: BACKOFFICE_URL,
  token: GENERATOR_TOKEN,
  fetch: () => Promise.resolve(new Response(published)),
});

let temp: TempDatabase;
let db: Db;
let model: ReturnType<typeof fixtureModel>;
let log: ExecutionLog;
let queue: QueueRunner | undefined;
/** Avisos de parada (platform#1093) recebidos no teste. */
let notices: StoppedProduction[];
beforeEach(async () => {
  notices = [];
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  await migrateQueue(temp.pool, logger);
  // A fila do Backoffice, no schema padrão, como o apps/backoffice/src/bin/migrate.ts.
  await runMigrations({ pgPool: temp.pool });
  model = fixtureModel();
  log = createExecutionLog(db);
});
afterEach(async () => {
  await queue?.stop();
  queue = undefined;
  await temp.drop();
});

const request = ProduceArticleRequestSchema.parse({
  siteId: 'jardim',
  pipelineId: EXAMPLE_PIPELINE_ID,
  brief: 'Como podar roseiras no inverno.',
  attachments: [],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
});

function deps(overrides: Partial<RunStageDeps> = {}): RunStageDeps {
  return {
    db,
    models: singleModel({ id: 'fixture', provider: 'fixture', languageModel: model }),
    imageModels: singleImageModel(fixtureImageModel()),
    log,
    logger,
    costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
    bodyImagesMax: 2,
    maxRunning: MAX_RUNNING,
    maxAttempts: MAX_ATTEMPTS,
    readPublished,
    deliverContent: fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN).deliverContent,
    deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
    storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
    notifyStop: (stopped) => {
      notices.push(stopped);
      return Promise.resolve();
    },
    ...overrides,
  };
}

async function start(maxRunning = MAX_RUNNING): Promise<number> {
  const started = await startProduction(db, request, { maxRunning, maxAttempts: MAX_ATTEMPTS });
  if (!started.ok) throw new Error('produção não iniciada');
  return Number(started.productionId);
}

async function production(id: number) {
  const [row] = await db.select().from(productions).where(eq(productions.id, id));
  if (row === undefined) throw new Error(`produção ${String(id)} ausente`);
  return row;
}

async function steps(id: number) {
  return db
    .select()
    .from(productionSteps)
    .where(eq(productionSteps.productionId, id))
    .orderBy(asc(productionSteps.id));
}

/** Trava o job e a fila como o worker de um processo que morreu no meio da tentativa. */
async function lockAsDeadWorker(schema: string, key: string, queueName: string) {
  await temp.pool.query(
    `update "${schema}"._private_jobs
        set locked_by = $1, locked_at = now(), attempts = attempts + 1
      where key = $2`,
    [DEAD_WORKER, key],
  );
  await temp.pool.query(
    `update "${schema}"._private_job_queues set locked_by = $1, locked_at = now()
      where queue_name = $2`,
    [DEAD_WORKER, queueName],
  );
}

async function lockOwners(schema: string): Promise<string[]> {
  const { rows } = await temp.pool.query<{ locked_by: string }>(
    `select locked_by from "${schema}"._private_jobs where locked_by is not null
     union all
     select locked_by from "${schema}"._private_job_queues where locked_by is not null`,
  );
  return rows.map((row) => row.locked_by);
}

/** O processo anterior: concluiu as etapas sem custo e morreu no meio da chamada paga da intro. */
async function crashDuringIntro(): Promise<{ id: number; interruptedRunId: string }> {
  const id = await start();
  expect(await runStage(deps(), { productionId: id, stage: 'brief' })).toBe('completed_stage');
  expect(await runStage(deps(), { productionId: id, stage: 'published' })).toBe('completed_stage');
  const [intro] = await db
    .insert(productionSteps)
    .values({ productionId: id, step: 'intro', attempts: 1 })
    .returning({ id: productionSteps.id });
  const interruptedRunId = await log.open({
    source: { siteId: 'jardim' },
    recipe: { id: EXAMPLE_RECIPE_ID, version: 1 },
    inputs: { mode: 'generate', profile: request.profile },
    prompt: { system: 's', prompt: 'p' },
    model: 'fixture',
    startedAt: new Date(Date.now() - 60_000),
    stepId: intro?.id,
  });
  const queueName = productionQueue(id);
  await lockAsDeadWorker(QUEUE_SCHEMA, `${queueName}:intro`, queueName);
  return { id, interruptedRunId };
}

describe('recuperação na partida', () => {
  it('a produção interrompida termina sozinha, sem refazer nem pagar de novo etapa concluída', async () => {
    const { id, interruptedRunId } = await crashDuringIntro();
    const [briefBefore] = await steps(id);
    // Job travado do Backoffice, no mesmo banco: a recuperação do motor não o vê.
    await quickAddJob(
      { pgPool: temp.pool },
      'build',
      {},
      { queueName: 'build:jardim', jobKey: 'b' },
    );
    await lockAsDeadWorker('graphile_worker', 'b', 'build:jardim');
    const bootAt = new Date();

    const startedAt = Date.now();
    queue = startQueueRunner({
      pool: temp.pool,
      taskList: generatorTasks({ ...deps(), stallMinutes: 60, heartbeatBaseUrl: undefined }),
      logger,
      beforeFirstRun: async () => {
        await recoverInterruptedProductions(db, bootAt);
      },
    });
    await expect
      .poll(async () => (await production(id)).state, { timeout: 15_000 })
      .toBe('completed');
    // Bem abaixo das 4 h em que o Graphile soltaria a trava sozinho.
    expect(Date.now() - startedAt).toBeLessThan(15_000);

    const done = await steps(id);
    expect(done.map((step) => [step.step, step.attempts, step.finishedAt !== null])).toEqual([
      ['brief', 1, true],
      ['published', 1, true],
      ['intro', 2, true],
      ['assemble', 1, true],
      ['deliver', 1, true],
    ]);
    expect(done[0]).toEqual(briefBefore);

    // A execução da intro interrompida fechou; a nova tentativa é a única chamada paga.
    const paid = await db.select().from(executions).orderBy(asc(executions.id));
    expect(paid.map((row) => [String(row.id), row.stepId, row.outcome, row.failureReason])).toEqual(
      [
        [interruptedRunId, done[2]?.id, 'failed', INTERRUPTED_REASON],
        [expect.any(String), done[2]?.id, 'succeeded', null],
      ],
    );
    expect(model.doGenerateCalls).toHaveLength(1);

    expect(await lockOwners(QUEUE_SCHEMA)).toEqual([]);
    expect(await lockOwners('graphile_worker')).toEqual([DEAD_WORKER, DEAD_WORKER]);
  });

  it('fecha só as execuções abertas antes da partida, com duração e fim', async () => {
    const before = await log.open({
      source: undefined,
      recipe: { id: EXAMPLE_RECIPE_ID, version: 1 },
      inputs: { mode: 'generate', profile: request.profile },
      prompt: { system: 's', prompt: 'p' },
      model: 'fixture',
      startedAt: new Date(Date.now() - 30_000),
    });
    const bootAt = new Date();
    // Aberta pela rota de receita depois da partida, com a chamada ainda em curso.
    const after = await log.open({
      source: undefined,
      recipe: { id: EXAMPLE_RECIPE_ID, version: 1 },
      inputs: { mode: 'generate', profile: request.profile },
      prompt: { system: 's', prompt: 'p' },
      model: 'fixture',
      startedAt: new Date(bootAt.getTime() + 1),
    });

    const recovered = await recoverInterruptedProductions(db, bootAt);
    expect(recovered).toEqual({ executions: [Number(before)], workers: [] });

    const rows = await db.select().from(executions).orderBy(asc(executions.id));
    expect(rows[0]).toMatchObject({ outcome: 'failed', failureReason: INTERRUPTED_REASON });
    expect(rows[0]?.finishedAt).not.toBeNull();
    expect(rows[0]?.durationMs).toBeGreaterThanOrEqual(30_000);
    expect(rows[1]).toMatchObject({
      id: Number(after),
      outcome: 'running',
      failureReason: null,
      finishedAt: null,
    });
  });

  it('sem nada preso, não muda nada', async () => {
    const id = await start();
    expect(await recoverInterruptedProductions(db, new Date())).toEqual({
      executions: [],
      workers: [],
    });
    expect(await production(id)).toMatchObject({ state: 'running' });
  });
});

describe('varredura das produções sem progresso', () => {
  async function stalledFor(id: number, minutes: number) {
    await temp.pool.query(
      `update generator.productions set progressed_at = now() - make_interval(mins => $2)
        where id = $1`,
      [id, minutes],
    );
  }

  it('para como stalled só a produção em curso além do prazo', async () => {
    const stalled = await start();
    const recent = await start();
    const finished = await start();
    for (const stage of ['brief', 'published', 'intro', 'assemble', 'deliver']) {
      await runStage(deps(), { productionId: finished, stage });
    }
    await stalledFor(stalled, 61);
    await stalledFor(recent, 59);
    await stalledFor(finished, 600);
    const finishedBefore = await production(finished);

    expect(
      await stopStalledProductions(db, 60, { maxRunning: MAX_RUNNING, maxAttempts: MAX_ATTEMPTS }),
    ).toEqual({
      stopped: [{ productionId: stalled, siteId: 'jardim' }],
      admitted: [],
    });

    const stopped = await production(stalled);
    expect(stopped).toMatchObject({ state: 'stopped', stopReason: 'stalled' });
    expect(stopped.finishedAt).not.toBeNull();
    expect(await production(recent)).toMatchObject({ state: 'running', stopReason: null });
    expect(await production(finished)).toEqual(finishedBefore);

    // O job pendente da produção parada sai sem rodar a etapa.
    expect(await runStage(deps(), { productionId: stalled, stage: 'brief' })).toBe(
      'skipped_inactive_production',
    );
    expect(await steps(stalled)).toEqual([]);
  });

  it('a vaga da produção parada vai para a mais antiga em espera, na mesma transação', async () => {
    const stalled = await start(1);
    const waiting = await start(1);
    expect(await production(waiting)).toMatchObject({ state: 'queued' });
    await stalledFor(stalled, 61);

    expect(
      await stopStalledProductions(db, 60, { maxRunning: 1, maxAttempts: MAX_ATTEMPTS }),
    ).toEqual({
      stopped: [{ productionId: stalled, siteId: 'jardim' }],
      admitted: [waiting],
    });
    expect(await production(waiting)).toMatchObject({ state: 'running' });
  });

  it('sem produção parada, não admite ninguém', async () => {
    await start(1);
    const waiting = await start(1);

    expect(
      await stopStalledProductions(db, 60, { maxRunning: 2, maxAttempts: MAX_ATTEMPTS }),
    ).toEqual({
      stopped: [],
      admitted: [],
    });
    expect(await production(waiting)).toMatchObject({ state: 'queued' });
  });

  it('pela task da fila do motor', async () => {
    const id = await start();
    await stalledFor(id, 30);
    // Sem o job da etapa: rodar a etapa marcaria progresso antes da varredura.
    await temp.pool.query(`delete from "${QUEUE_SCHEMA}"._private_jobs`);
    queue = startQueueRunner({
      pool: temp.pool,
      taskList: generatorTasks({ ...deps(), stallMinutes: 20, heartbeatBaseUrl: undefined }),
      logger,
    });
    await quickAddJob({ pgPool: temp.pool, schema: QUEUE_SCHEMA }, SWEEP_STALLED_TASK, {});

    await expect
      .poll(async () => (await production(id)).stopReason, { timeout: 15_000 })
      .toBe('stalled');
    await expect
      .poll(() => notices)
      .toEqual([{ productionId: id, siteId: 'jardim', reason: 'stalled' }]);
  });

  it('a task avisa cada parada uma vez, com o site e o motivo', async () => {
    const stalled = await start();
    const recent = await start();
    await stalledFor(stalled, 61);
    const sweep = createSweepStalledTask({ ...deps(), stallMinutes: 60 });

    await sweep({}, {} as never);
    // A segunda varredura não acha a produção já parada: nenhum aviso a mais.
    await sweep({}, {} as never);

    expect(notices).toEqual([{ productionId: stalled, siteId: 'jardim', reason: 'stalled' }]);
    expect(await production(recent)).toMatchObject({ state: 'running' });
  });
});
