import { quickAddJob, runMigrations } from 'graphile-worker';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDb } from '../../src/db/client.ts';
import { resolveModel, singleModel } from '../../src/llm/model.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { memoryExecutionLog } from '../../src/testing/memory-executions.ts';
import { QUEUE_SCHEMA, startQueueRunner, type QueueRunner } from '../../src/jobs/runner.ts';
import { generatorTasks } from '../../src/jobs/task-list.ts';
import { PROBE_TASK } from '../../src/jobs/tasks/probe.ts';
import { createTempDatabase, runMigrateCommand, type TempDatabase } from './helpers.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleImageModel } from '../../src/llm/image.ts';

// A fila do motor (generator_worker) com o runner de verdade, num banco descartável que também
// tem a fila do Backoffice (graphile_worker, como o apps/backoffice/src/bin/migrate.ts).

let db: TempDatabase;
let queue: QueueRunner | undefined;
beforeEach(async () => {
  db = await createTempDatabase();
  const run = await runMigrateCommand(db.url);
  expect(run.code, run.output).toBe(0);
  await runMigrations({ pgPool: db.pool });
});
afterEach(async () => {
  await queue?.stop();
  queue = undefined;
  await db.drop();
});

async function pendingJobs(schema: string): Promise<number> {
  const { rows } = await db.pool.query<{ count: string }>(
    `select count(*) from "${schema}"._private_jobs`,
  );
  return Number(rows[0]?.count);
}

describe('fila do motor', () => {
  it('executa a sonda enfileirada no schema do motor; a fila do Backoffice fica vazia', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    const taskList = generatorTasks({
      logger,
      db: createDb(db.pool),
      models: singleModel(resolveModel('fixture')),
      imageModels: singleImageModel(fixtureImageModel()),
      log: memoryExecutionLog(),
      stallMinutes: 60,
      maxAttempts: 3,
      readPublished: () => Promise.reject(new Error('leitura do publicado inesperada')),
      deliverContent: () => Promise.reject(new Error('entrega inesperada')),
      deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
      storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
      costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
      bodyImagesMax: 2,
      maxRunning: 2,
      notifyStop: noStopNotice,
      heartbeatBaseUrl: undefined,
    });
    queue = startQueueRunner({ pool: db.pool, taskList, logger });

    const job = await quickAddJob({ pgPool: db.pool, schema: QUEUE_SCHEMA }, PROBE_TASK, {});
    expect(await pendingJobs('graphile_worker')).toBe(0);

    await expect
      .poll(() => lines.some((line) => line.includes('sonda executada')), { timeout: 10_000 })
      .toBe(true);
    const ran = lines.map((line) => JSON.parse(line) as { msg: string; jobId?: string });
    expect(ran.find((line) => line.msg === 'sonda executada')?.jobId).toBe(job.id);
    // Job concluído sai da tabela.
    await expect.poll(() => pendingJobs(QUEUE_SCHEMA)).toBe(0);
    expect(await pendingJobs('graphile_worker')).toBe(0);
  });

  it('um job no schema do motor não aparece na fila do Backoffice, e vice-versa', async () => {
    await quickAddJob({ pgPool: db.pool, schema: QUEUE_SCHEMA }, PROBE_TASK, {});
    await quickAddJob({ pgPool: db.pool }, 'tarefa-do-backoffice', {});

    const tasks = async (schema: string) =>
      (
        await db.pool.query<{ identifier: string }>(
          `select t.identifier from "${schema}"._private_jobs j
             join "${schema}"._private_tasks t on t.id = j.task_id`,
        )
      ).rows.map((row) => row.identifier);
    expect(await tasks(QUEUE_SCHEMA)).toEqual([PROBE_TASK]);
    expect(await tasks('graphile_worker')).toEqual(['tarefa-do-backoffice']);
  });
});
