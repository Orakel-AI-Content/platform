import type { Task } from 'graphile-worker';
import type { Logger } from 'pino';

/** Task de sonda: só prova que o runner do motor pega jobs da fila dele. */
export const PROBE_TASK = 'probe';

export function createProbeTask(logger: Logger): Task {
  return (_payload, helpers) => {
    logger.info({ jobId: helpers.job.id, task: PROBE_TASK }, 'sonda executada');
  };
}
