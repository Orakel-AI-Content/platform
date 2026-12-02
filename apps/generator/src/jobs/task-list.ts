import type { TaskList } from 'graphile-worker';
import type { Logger } from 'pino';

import { createProbeTask, PROBE_TASK } from './tasks/probe.ts';

export interface GeneratorTaskDeps {
  logger: Logger;
}

/** Tasks que o runner do motor executa; as etapas do artigo entram aqui. */
export function generatorTasks(deps: GeneratorTaskDeps): TaskList {
  return { [PROBE_TASK]: createProbeTask(deps.logger) };
}
