import type { Task } from 'graphile-worker';
import type { Logger } from 'pino';

import type { Db } from '../../db/client.ts';
import type { NotifyStop } from '../../productions/notify-stop.ts';
import { stopStalledProductions } from '../../productions/recover.ts';

/** Varredura das produções sem progresso (platform#1068), pelo cron do runner do motor. */
export const SWEEP_STALLED_TASK = 'sweep-stalled';

/** A cada 5 minutos, numa tentativa só: a próxima é o próprio cron. */
export const GENERATOR_CRONTAB = `*/5 * * * * ${SWEEP_STALLED_TASK} ?max=1`;

export interface SweepStalledDeps {
  db: Db;
  logger: Logger;
  stallMinutes: number;
  /** Teto de produções `running`, para admitir as em espera na vaga liberada. */
  maxRunning: number;
  /** Tentativas do job da primeira etapa de quem for admitido (PRODUCTION_STAGE_MAX_ATTEMPTS). */
  maxAttempts: number;
  /** Aviso de cada parada (src/productions/notify-stop.ts). */
  notifyStop: NotifyStop;
}

/**
 * Para como `stalled` a produção em curso sem etapa concluída há mais de `stallMinutes`, admite
 * as em espera nas vagas liberadas e, depois do commit, avisa cada parada.
 */
export function createSweepStalledTask(deps: SweepStalledDeps): Task {
  const { db, logger, stallMinutes, maxRunning, maxAttempts, notifyStop } = deps;
  return async () => {
    const { stopped, admitted } = await stopStalledProductions(db, stallMinutes, {
      maxRunning,
      maxAttempts,
    });
    for (const { productionId, siteId } of stopped) {
      logger.warn({ productionId, stallMinutes }, 'produção sem progresso parada por prazo');
      await notifyStop({ productionId, siteId, reason: 'stalled' });
    }
    if (admitted.length > 0) logger.info({ admitted }, 'produções em espera admitidas na vaga');
  };
}
