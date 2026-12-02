import { eq } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { sentryAlertState } from '../../db/schema/index.ts';
import { LEGACY_SENTRY_ALERT_STATE_ID } from '../../db/schema/alerts.ts';

// Marca do aviso de erros no Slack (platform#993), uma por projeto do Sentry (platform#1089): o
// único estado guardado no banco. O agrupamento, a contagem e o "resolvido" continuam do Sentry.

export type ReadAlertMarkOptions = {
  /**
   * Sem marca própria, o projeto herda a da linha de antes da lista (`'sentry'`), que passa a
   * ser dele. Só o primeiro projeto da lista herda: é o que já era lido antes dela.
   */
  adoptLegacy?: boolean;
};

/** Instante até onde os problemas do projeto já foram avisados; `undefined` antes do primeiro. */
export async function readAlertMark(
  db: Executor,
  project: string,
  options: ReadAlertMarkOptions = {},
): Promise<Date | undefined> {
  const [row] = await db
    .select({ noticedUntil: sentryAlertState.noticedUntil })
    .from(sentryAlertState)
    .where(eq(sentryAlertState.id, project));
  if (row !== undefined || options.adoptLegacy !== true) return row?.noticedUntil;
  const [adopted] = await db
    .update(sentryAlertState)
    .set({ id: project, updatedAt: new Date() })
    .where(eq(sentryAlertState.id, LEGACY_SENTRY_ALERT_STATE_ID))
    .returning({ noticedUntil: sentryAlertState.noticedUntil });
  return adopted?.noticedUntil;
}

/** Grava a marca do projeto (cria a linha na primeira vez). */
export async function writeAlertMark(
  db: Executor,
  project: string,
  noticedUntil: Date,
): Promise<void> {
  const updatedAt = new Date();
  await db
    .insert(sentryAlertState)
    .values({ id: project, noticedUntil, updatedAt })
    .onConflictDoUpdate({ target: sentryAlertState.id, set: { noticedUntil, updatedAt } });
}
