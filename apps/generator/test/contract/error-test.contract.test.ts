import { reportJobFailures, type FailureReport } from '@orakel/monitoring/sentry';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { errorTestQueue, runErrorTest } from '../../src/bin/error-test.ts';
import { createDb } from '../../src/db/client.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { resolveModel, singleModel } from '../../src/llm/model.ts';
import { QUEUE_SCHEMA, startQueueRunner, type QueueRunner } from '../../src/jobs/runner.ts';
import { generatorTasks } from '../../src/jobs/task-list.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { ERROR_TEST_MESSAGE, ERROR_TEST_TASK } from '../../src/jobs/tasks/error-test.ts';
import { memoryExecutionLog } from '../../src/testing/memory-executions.ts';
import { createTempDatabase, runMigrateCommand, type TempDatabase } from './helpers.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleImageModel } from '../../src/llm/image.ts';

// O comando de erro de teste contra a fila de verdade (generator_worker): o runner do motor pega o
// job, a falha definitiva passa pelo reportJobFailures uma vez e o comando a confirma e tira o job.

let db: TempDatabase;
let queue: QueueRunner | undefined;
beforeEach(async () => {
  db = await createTempDatabase();
  const run = await runMigrateCommand(db.url);
  expect(run.code, run.output).toBe(0);
});
afterEach(async () => {
  await queue?.stop();
  queue = undefined;
  await db.drop();
});

describe('erro de teste do motor', () => {
  it('o job falha uma vez, é relatado uma vez e sai da fila', async () => {
    const logger = pino({ level: 'silent' });
    const reports: FailureReport[] = [];
    queue = startQueueRunner({
      pool: db.pool,
      logger,
      taskList: generatorTasks({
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
        heartbeatBaseUrl: undefined,
        notifyStop: noStopNotice,
      }),
      onEvents: (events) => {
        reportJobFailures(events, { report: (report) => reports.push(report) });
      },
    });

    const result = await runErrorTest(
      errorTestQueue(createDb(db.pool)),
      { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
      { timeoutMs: 20_000, pollMs: 200 },
    );

    expect(result.ok, result.detail).toBe(true);
    expect(result.detail).toContain(ERROR_TEST_MESSAGE);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.tags).toEqual({ task: ERROR_TEST_TASK });
    const { rows } = await db.pool.query<{ count: string }>(
      `select count(*) from "${QUEUE_SCHEMA}"._private_jobs`,
    );
    expect(Number(rows[0]?.count)).toBe(0);
  }, 30_000);
});
