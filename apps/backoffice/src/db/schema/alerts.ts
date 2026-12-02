import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Chave da marca de antes da lista de projetos (platform#993, uma linha só): o primeiro projeto
 * da lista a herda na primeira leitura (platform#1089).
 */
export const LEGACY_SENTRY_ALERT_STATE_ID = 'sentry';

/**
 * Marca do aviso de erros no Slack (platform#993), uma linha por projeto do Sentry (platform#1089):
 * `id` é o slug do projeto e `noticedUntil` o instante até onde os problemas dele já foram
 * avisados. Operacional: fora do snapshot, sem mudança pendente.
 */
export const sentryAlertState = pgTable('sentry_alert_state', {
  id: text().primaryKey(),
  noticedUntil: timestamp({ withTimezone: true }).notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
