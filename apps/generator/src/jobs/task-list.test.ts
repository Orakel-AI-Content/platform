import type { JobHelpers } from 'graphile-worker';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import type { Db } from '../db/client.ts';
import { resolveModel, singleModel } from '../llm/model.ts';
import { memoryExecutionLog } from '../testing/memory-executions.ts';
import { GENERATOR_CRONTAB, generatorTasks, type GeneratorTaskDeps } from './task-list.ts';
import { ERROR_TEST_TASK } from './tasks/error-test.ts';
import { HEARTBEAT_TASK } from './tasks/heartbeat.ts';
import { PROBE_TASK } from './tasks/probe.ts';
import { RUN_STAGE_TASK } from './tasks/run-stage.ts';
import { SWEEP_STALLED_TASK } from './tasks/sweep-stalled.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../env.ts';
import { noStopNotice } from '../productions/notify-stop.ts';
import { fixtureImageModel } from '../llm/image-fixture.ts';
import { singleImageModel } from '../llm/image.ts';

function deps(logger: GeneratorTaskDeps['logger']): GeneratorTaskDeps {
  return {
    logger,
    // A sonda e o payload inválido não tocam no banco.
    db: {} as Db,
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
  };
}

describe('generatorTasks', () => {
  it('registra a sonda, a etapa, a varredura, o sinal de vida e o erro de teste', () => {
    expect(Object.keys(generatorTasks(deps(pino({ level: 'silent' }))))).toEqual([
      PROBE_TASK,
      RUN_STAGE_TASK,
      SWEEP_STALLED_TASK,
      HEARTBEAT_TASK,
      ERROR_TEST_TASK,
    ]);
  });

  it('o cron roda a varredura e o sinal de vida a cada 5 minutos, numa tentativa só', () => {
    expect(GENERATOR_CRONTAB.split('\n')).toEqual([
      `*/5 * * * * ${SWEEP_STALLED_TASK} ?max=1`,
      '*/5 * * * * heartbeat ?max=1',
    ]);
  });

  it('o sinal de vida sem HEARTBEAT_BASE_URL resolve sem enviar nada', async () => {
    const tasks = generatorTasks(deps(pino({ level: 'silent' })));
    await expect(
      tasks[HEARTBEAT_TASK]?.({}, { job: { id: '9' } } as unknown as JobHelpers),
    ).resolves.toBeUndefined();
  });

  it('a sonda só loga o job executado', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    const tasks = generatorTasks(deps(logger));

    await tasks[PROBE_TASK]?.({}, { job: { id: '42' } } as unknown as JobHelpers);

    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ jobId: '42', msg: 'sonda executada' });
  });

  it('falha o job de etapa com payload fora do formato, sem tocar no banco', async () => {
    const tasks = generatorTasks(deps(pino({ level: 'silent' })));
    const helpers = { job: { id: '7' } } as unknown as JobHelpers;
    for (const payload of [
      {},
      { productionId: 0, stage: 'brief' },
      { productionId: 1, stage: '' },
    ]) {
      await expect(tasks[RUN_STAGE_TASK]?.(payload, helpers)).rejects.toThrow('fora do formato');
    }
  });
});
