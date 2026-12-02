import type { TaskList } from 'graphile-worker';
import type { Logger } from 'pino';

import type { DeliverContent } from '../backoffice/contents.ts';
import type { ReadPublished } from '../backoffice/published.ts';
import type { Db } from '../db/client.ts';
import type { ExecutionLog } from '../executions.ts';
import type { ModelSet } from '../llm/model.ts';
import { createErrorTestTask, ERROR_TEST_TASK } from './tasks/error-test.ts';
import { createProbeTask, PROBE_TASK } from './tasks/probe.ts';
import { createRunStageTask, RUN_STAGE_TASK } from './tasks/run-stage.ts';
import { createSweepStalledTask, SWEEP_STALLED_TASK } from './tasks/sweep-stalled.ts';

export interface GeneratorTaskDeps {
  logger: Logger;
  db: Db;
  models: ModelSet;
  log: ExecutionLog;
  /** Prazo sem progresso da varredura (PRODUCTION_STALL_MINUTES). */
  stallMinutes: number;
  /** Tentativas de cada etapa de produção (PRODUCTION_STAGE_MAX_ATTEMPTS). */
  maxAttempts: number;
  readPublished: ReadPublished;
  deliverContent: DeliverContent;
  /** Teto de custo por artigo, em dólares (PRODUCTION_COST_CEILING_USD). */
  costCeilingUsd: number;
  /** Teto de produções `running` (GENERATOR_MAX_RUNNING_PRODUCTIONS), para a admissão. */
  maxRunning: number;
}

/**
 * Tasks que o runner do motor executa: a sonda, as etapas das produções, a varredura das
 * produções sem progresso (no cron, `GENERATOR_CRONTAB`) e o erro de teste (`bin/error-test.ts`).
 */
export function generatorTasks(deps: GeneratorTaskDeps): TaskList {
  return {
    [PROBE_TASK]: createProbeTask(deps.logger),
    [RUN_STAGE_TASK]: createRunStageTask(deps),
    [SWEEP_STALLED_TASK]: createSweepStalledTask(deps),
    [ERROR_TEST_TASK]: createErrorTestTask(),
  };
}
