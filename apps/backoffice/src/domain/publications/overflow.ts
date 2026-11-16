import type { Result } from '@orakel/content-model';

import type { Executor } from '../../db/client.ts';
import type { Actor } from '../access/rbac.ts';
import { nextPublicationSlot, PUBLISH_SLOT_HORIZON_DAYS, publishVersion } from './publish.ts';
import { schedulePublication } from './schedule.ts';

/**
 * Desfecho de uma publicação com transbordo (workspace#89): no ar agora ou agendada em `at`.
 * `overflowed` diz que o dia pedido estava cheio e a publicação foi para a próxima vaga.
 */
export type PublicationOutcome = {
  publicationId: number;
  outcome: 'published' | 'scheduled';
  at: Date;
  overflowed: boolean;
};

/** A recusa foi o limite diário do site (`publication.daily_limit`). */
export const isDailyLimit = (result: Result<unknown>): boolean =>
  !result.ok && result.issues.some((issue) => issue.code === 'publication.daily_limit');

/**
 * Transbordo do limite diário: agenda na próxima vaga (`nextPublicationSlot`), no mesmo
 * horário de `from`. Sem vaga no horizonte (inclusive com o limite `0`), `publication.no_slot`.
 */
export async function scheduleOnNextSlot(
  tx: Executor,
  actor: Actor,
  siteId: string,
  contentId: number,
  version: number,
  from: Date,
  now: Date,
): Promise<Result<PublicationOutcome>> {
  const at = await nextPublicationSlot(tx, siteId, from);
  if (at === undefined) {
    return {
      ok: false,
      issues: [
        {
          code: 'publication.no_slot',
          message: `O site ${siteId} não tem vaga de publicação nos próximos ${PUBLISH_SLOT_HORIZON_DAYS} dias (dia de São Paulo)`,
          path: [],
        },
      ],
    };
  }
  const scheduled = await schedulePublication(tx, actor, siteId, contentId, version, at, { now });
  if (!scheduled.ok) return scheduled;
  return {
    ok: true,
    value: {
      publicationId: scheduled.value.publicationId,
      outcome: 'scheduled',
      at,
      overflowed: true,
    },
  };
}

/**
 * Publica a versão aprovada agora (`publishVersion`); com o limite do dia de São Paulo
 * atingido, agenda no primeiro dia seguinte com vaga, no mesmo horário de `now`
 * (`scheduleOnNextSlot`). As outras recusas voltam como estão.
 */
export async function publishNowOrNextSlot(
  tx: Executor,
  actor: Actor,
  siteId: string,
  contentId: number,
  version: number,
  now: Date,
): Promise<Result<PublicationOutcome>> {
  const published = await publishVersion(tx, actor, siteId, contentId, version, { now });
  if (published.ok) {
    return {
      ok: true,
      value: {
        publicationId: published.value.publicationId,
        outcome: 'published',
        at: now,
        overflowed: false,
      },
    };
  }
  if (!isDailyLimit(published)) return published;
  return scheduleOnNextSlot(tx, actor, siteId, contentId, version, now, now);
}
