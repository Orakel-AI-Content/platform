import type { Task } from 'graphile-worker';

import type { Db } from '../../db/client.ts';
import { runDailyRound } from '../../domain/briefs/daily-round.ts';
import type { DispatchOptions } from '../../domain/briefs/dispatch.ts';

export type DailyGenerationTaskDeps = {
  db: Db;
  /** Motor (nulo sem endereço ou credencial) e pipeline de artigo do disparo. */
  briefDispatch: DispatchOptions;
};

/** Instante agendado pelo cron (`_cron.ts`): na reposição (`fill`), o dia é o do horário perdido. */
function scheduledAt(payload: unknown): Date | undefined {
  const ts = (payload as { _cron?: { ts?: unknown } } | null)?._cron?.ts;
  if (typeof ts !== 'string') return undefined;
  const at = new Date(ts);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/**
 * Rodada diária da geração (workspace#170, R2), pelo cron do backoffice-worker. A decisão e a
 * gravação do desfecho ficam no domínio; aqui só o registro de cada site. Erro inesperado num
 * site não para os outros, mas faz o job falhar no fim, para chegar ao Sentry: a repetição não
 * adiantaria, porque a rodada do dia já está gravada em todos os sites.
 */
export function createDailyGenerationTask(deps: DailyGenerationTaskDeps): Task {
  return async (payload, helpers) => {
    const now = scheduledAt(payload);
    const report = await runDailyRound(deps.db, {
      ...deps.briefDispatch,
      ...(now === undefined ? {} : { now }),
    });
    for (const site of report.sites) {
      if (site.skipped) {
        helpers.logger.info(`rodada de ${report.day} em ${site.siteId}: já feita, pulada`);
      } else if (site.result === 'falha_motor') {
        helpers.logger.warn(
          `rodada de ${report.day} em ${site.siteId}: falha do motor depois de ${site.dispatchedCount} disparo(s): ${site.failure ?? ''}`,
        );
      } else {
        helpers.logger.info(
          `rodada de ${report.day} em ${site.siteId}: ${site.result}, ${site.dispatchedCount} disparo(s)`,
        );
      }
    }
    if (report.errors.length > 0) {
      const sites = report.errors.map((e) => e.siteId).join(', ');
      throw new AggregateError(
        report.errors.map((e) => e.error),
        `Rodada diária de ${report.day} com erro inesperado em: ${sites}`,
      );
    }
  };
}
