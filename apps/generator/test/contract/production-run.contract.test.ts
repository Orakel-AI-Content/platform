import { EXAMPLE_RECIPE_ID, ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { asc, eq } from 'drizzle-orm';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productionSteps, productions } from '../../src/db/schema.ts';
import { createExecutionLog, type ExecutionLog } from '../../src/executions.ts';
import {
  migrateQueue,
  QUEUE_SCHEMA,
  startQueueRunner,
  type QueueRunner,
} from '../../src/jobs/runner.ts';
import { generatorTasks } from '../../src/jobs/task-list.ts';
import { FIXTURE_RECIPE_OUTPUTS, fixtureModel } from '../../src/llm/fixture.ts';
import { singleModel } from '../../src/llm/model.ts';
import { EXAMPLE_PIPELINE_ID } from '../../src/pipelines/example.ts';
import { RUN_STAGE_TASK } from '../../src/productions/queue.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Produção em etapas (platform#1067) no Postgres de verdade, com a fila do motor
// (generator_worker) e o modelo fixture: o pipeline de exemplo de ponta a ponta, a etapa já
// concluída que não roda de novo, a conclusão e o enfileiramento na mesma transação e a chamada
// paga sempre registrada e ligada à etapa.

const logger = pino({ level: 'silent' });
const MAX_ATTEMPTS = 3;

let temp: TempDatabase;
let db: Db;
let model: ReturnType<typeof fixtureModel>;
let log: ExecutionLog;
let queue: QueueRunner | undefined;
beforeEach(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  await migrateQueue(temp.pool, logger);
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
  attachments: ['Ficha da roseira.'],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
  extraInstructions: 'Tom leve.',
});

function deps(overrides: Partial<RunStageDeps> = {}): RunStageDeps {
  return {
    db,
    models: singleModel({ id: 'fixture', provider: 'fixture', languageModel: model }),
    log,
    logger,
    maxAttempts: MAX_ATTEMPTS,
    ...overrides,
  };
}

async function start(): Promise<number> {
  const started = await startProduction(db, request, { maxAttempts: MAX_ATTEMPTS });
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

/** Jobs pendentes da fila do motor: task, fila, chave e payload. */
async function jobs() {
  const { rows } = await temp.pool.query<{
    task: string;
    queue: string | null;
    key: string | null;
    payload: unknown;
  }>(
    `select t.identifier as task, q.queue_name as queue, j.key, j.payload
       from "${QUEUE_SCHEMA}"._private_jobs j
       join "${QUEUE_SCHEMA}"._private_tasks t on t.id = j.task_id
       left join "${QUEUE_SCHEMA}"._private_job_queues q on q.id = j.job_queue_id
      order by j.id`,
  );
  return rows;
}

const introText = (FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID] as { text: string }).text;

describe('iniciar produção', () => {
  it('grava a produção em curso e enfileira a primeira etapa na fila dela', async () => {
    const started = await startProduction(db, request, { maxAttempts: MAX_ATTEMPTS });
    if (!started.ok) throw new Error('produção não iniciada');
    expect(started.productionId).toMatch(/^[1-9]\d*$/);
    const id = Number(started.productionId);

    expect(await production(id)).toMatchObject({
      siteId: 'jardim',
      pipeline: EXAMPLE_PIPELINE_ID,
      request,
      state: 'running',
      stopReason: null,
      finishedAt: null,
    });
    expect(await jobs()).toEqual([
      {
        task: RUN_STAGE_TASK,
        queue: `production:${String(id)}`,
        key: `production:${String(id)}:brief`,
        payload: { productionId: id, stage: 'brief' },
      },
    ]);
  });

  it('recusa pipeline desconhecido sem gravar produção nem job', async () => {
    const started = await startProduction(
      db,
      { ...request, pipelineId: 'nao-existe' },
      { maxAttempts: MAX_ATTEMPTS },
    );
    expect(started).toEqual({ ok: false, code: 'unknown_pipeline', pipelineId: 'nao-existe' });
    expect(await db.select().from(productions)).toEqual([]);
    expect(await jobs()).toEqual([]);
  });

  it('não grava a produção se o enfileiramento falhar', async () => {
    const failing = () => Promise.reject(new Error('fila fora do ar'));
    await expect(
      startProduction(db, request, { maxAttempts: MAX_ATTEMPTS, enqueue: failing }),
    ).rejects.toThrow('fila fora');
    expect(await db.select().from(productions)).toEqual([]);
  });
});

describe('produção em etapas', () => {
  it('roda o pipeline de exemplo pela fila, da primeira à última etapa, e conclui', async () => {
    queue = startQueueRunner({
      pool: temp.pool,
      taskList: generatorTasks({
        logger,
        db,
        models: deps().models,
        log,
        maxAttempts: MAX_ATTEMPTS,
      }),
      logger,
    });
    const id = await start();

    await expect
      .poll(async () => (await production(id)).state, { timeout: 15_000 })
      .toBe('completed');

    const done = await steps(id);
    expect(done.map((step) => [step.step, step.attempts, step.finishedAt !== null])).toEqual([
      ['brief', 1, true],
      ['intro', 1, true],
      ['assemble', 1, true],
    ]);
    // Cada etapa recebeu o pedido e os resultados das anteriores: assemble junta brief e intro.
    expect(done.map((step) => step.result)).toEqual([
      { brief: request.brief, attachments: 1 },
      { text: introText },
      { brief: request.brief, intro: introText },
    ]);
    expect((await production(id)).finishedAt).not.toBeNull();

    // A única chamada paga, a da intro, ficou registrada e ligada à etapa.
    const paid = await db.select().from(executions);
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({
      stepId: done[1]?.id,
      siteId: 'jardim',
      recipeId: EXAMPLE_RECIPE_ID,
      outcome: 'succeeded',
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    await expect.poll(jobs).toEqual([]);
  });

  it('executar de novo o job de uma etapa concluída não roda a etapa nem abre execução', async () => {
    const id = await start();
    expect(await runStage(deps(), { productionId: id, stage: 'brief' })).toBe('completed_stage');
    expect(await runStage(deps(), { productionId: id, stage: 'intro' })).toBe('completed_stage');
    const before = await steps(id);

    expect(await runStage(deps(), { productionId: id, stage: 'intro' })).toBe(
      'skipped_finished_stage',
    );
    expect(await runStage(deps(), { productionId: id, stage: 'brief' })).toBe(
      'skipped_finished_stage',
    );

    expect(await steps(id)).toEqual(before);
    expect(await db.select().from(executions)).toHaveLength(1);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it('conclusão e enfileiramento na mesma transação: falhou o job seguinte, a etapa não conclui', async () => {
    const id = await start();
    const { progressedAt } = await production(id);
    const failing = () => Promise.reject(new Error('fila fora do ar'));

    await expect(
      runStage(deps({ enqueue: failing }), { productionId: id, stage: 'brief' }),
    ).rejects.toThrow('fila fora do ar');
    expect(await steps(id)).toMatchObject([
      { step: 'brief', attempts: 1, result: null, finishedAt: null },
    ]);
    expect((await production(id)).progressedAt).toEqual(progressedAt);
    expect((await jobs()).map((job) => job.key)).toEqual([`production:${String(id)}:brief`]);

    // A nova tentativa conclui a etapa e enfileira a seguinte, juntas.
    expect(await runStage(deps(), { productionId: id, stage: 'brief' })).toBe('completed_stage');
    expect(await steps(id)).toMatchObject([{ step: 'brief', attempts: 2 }]);
    expect((await steps(id))[0]?.finishedAt).not.toBeNull();
    expect((await jobs()).map((job) => job.key)).toEqual([
      `production:${String(id)}:brief`,
      `production:${String(id)}:intro`,
    ]);
  });

  it('sem a execução aberta, a etapa paga não chama o modelo nem conclui', async () => {
    const id = await start();
    await runStage(deps(), { productionId: id, stage: 'brief' });
    const closed: ExecutionLog = {
      open: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5432')),
      close: (id, execution) => log.close(id, execution),
    };

    await expect(
      runStage(deps({ log: closed }), { productionId: id, stage: 'intro' }),
    ).rejects.toThrow('Não foi possível registrar a execução');
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await db.select().from(executions)).toEqual([]);
    expect((await steps(id))[1]).toMatchObject({ step: 'intro', result: null, finishedAt: null });
  });

  it('a última etapa fecha a produção; job de produção encerrada não roda nada', async () => {
    const id = await start();
    for (const stage of ['brief', 'intro']) {
      await runStage(deps(), { productionId: id, stage });
    }
    expect(await runStage(deps(), { productionId: id, stage: 'assemble' })).toBe(
      'completed_production',
    );
    expect(await production(id)).toMatchObject({ state: 'completed' });

    expect(await runStage(deps(), { productionId: id, stage: 'assemble' })).toBe(
      'skipped_inactive_production',
    );
    expect(await steps(id)).toHaveLength(3);
  });
});
