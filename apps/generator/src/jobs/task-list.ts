import type { TaskList } from 'graphile-worker';
import type { Logger } from 'pino';

import type { ReadPublished } from '../backoffice/published.ts';
import type { Db } from '../db/client.ts';
import type { ExecutionLog } from '../executions.ts';
import type { ModelSet } from '../llm/model.ts';
import { createProbeTask, PROBE_TASK } from './tasks/probe.ts';
import { createRunStageTask, RUN_STAGE_TASK } from './tasks/run-stage.ts';

export interface GeneratorTaskDeps {
  logger: Logger;
  db: Db;
  models: ModelSet;
  log: ExecutionLog;
  /** Tentativas de cada etapa de produção (PRODUCTION_STAGE_MAX_ATTEMPTS). */
  maxAttempts: number;
  readPublished: ReadPublished;
  /** Teto de custo por artigo, em dólares (PRODUCTION_COST_CEILING_USD). */
  costCeilingUsd: number;
  /** Teto de produções `running` (GENERATOR_MAX_RUNNING_PRODUCTIONS), para a admissão. */
  maxRunning: number;
}

/** Tasks que o runner do motor executa: a sonda e as etapas das produções. */
export function generatorTasks(deps: GeneratorTaskDeps): TaskList {
  return {
    [PROBE_TASK]: createProbeTask(deps.logger),
    [RUN_STAGE_TASK]: createRunStageTask(deps),
  };
}
