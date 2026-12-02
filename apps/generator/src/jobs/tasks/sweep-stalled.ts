import type { Task } from 'graphile-worker';
import type { Logger } from 'pino';

import type { Db } from '../../db/client.ts';
import { stopStalledProductions } from '../../productions/recover.ts';

/** Varredura das produções sem progresso (platform#1068), pelo cron do runner do motor. */
export const SWEEP_STALLED_TASK = 'sweep-stalled';

/** A cada 5 minutos, numa tentativa só: a próxima é o próprio cron. */
export const GENERATOR_CRONTAB = `*/5 * * * * ${SWEEP_STALLED_TASK} ?max=1`;

export interface SweepStalledDeps {
  db: Db;
  logger: Logger;
  stallMinutes: number;
}

/** Para como `stalled` a produção em curso sem etapa concluída há mais de `stallMinutes`. */
export function createSweepStalledTask({ db, logger, stallMinutes }: SweepStalledDeps): Task {
  return async () => {
    for (const productionId of await stopStalledProductions(db, stallMinutes)) {
      logger.warn({ productionId, stallMinutes }, 'produção sem progresso parada por prazo');
    }
  };
}
