import type { Executor } from '../../db/client.ts';
import { sentryAlertState } from '../../db/schema/index.ts';
import { SENTRY_ALERT_STATE_ID } from '../../db/schema/alerts.ts';

// Marca do aviso de erros no Slack (platform#993): o único estado guardado no banco. O
// agrupamento, a contagem e o "resolvido" continuam sendo do Sentry.

/** Instante até onde os problemas já foram avisados; `undefined` antes da primeira execução. */
export async function readAlertMark(db: Executor): Promise<Date | undefined> {
  const [row] = await db
    .select({ noticedUntil: sentryAlertState.noticedUntil })
    .from(sentryAlertState);
  return row?.noticedUntil;
}

/** Grava a marca (cria a linha na primeira vez). */
export async function writeAlertMark(db: Executor, noticedUntil: Date): Promise<void> {
  const updatedAt = new Date();
  await db
    .insert(sentryAlertState)
    .values({ id: SENTRY_ALERT_STATE_ID, noticedUntil, updatedAt })
    .onConflictDoUpdate({ target: sentryAlertState.id, set: { noticedUntil, updatedAt } });
}
