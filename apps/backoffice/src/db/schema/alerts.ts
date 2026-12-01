import { sql } from 'drizzle-orm';
import { check, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/** Chave da única linha de `sentry_alert_state`. */
export const SENTRY_ALERT_STATE_ID = 'sentry';

/**
 * Marca do aviso de erros no Slack (platform#993): uma linha só, garantida pela chave fixa.
 * `noticedUntil` é o instante até onde os problemas do Sentry já foram avisados. Operacional:
 * fora do snapshot, sem mudança pendente.
 */
export const sentryAlertState = pgTable(
  'sentry_alert_state',
  {
    id: text().primaryKey().default(SENTRY_ALERT_STATE_ID),
    noticedUntil: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('sentry_alert_state_single_row', sql`${t.id} = 'sentry'`)],
);
