import { pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

import { sites } from './sites.ts';

/**
 * Instruções extras do site por tipo de texto (workspace#166, R1): uma linha por site e tipo,
 * sem versão. Não vão para o site: fora do snapshot, sem mudança pendente. O tipo é texto,
 * validado pela lista fechada do domínio, para acrescentar um tipo sem migração; tipo sem
 * linha é tipo sem instrução (gravar vazio apaga a linha).
 */
export const siteExtraInstructions = pgTable(
  'site_extra_instructions',
  {
    siteId: text()
      .notNull()
      .references(() => sites.id),
    textKind: text().notNull(),
    body: text().notNull(),
    /** E-mail de quem salvou por último. */
    updatedBy: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.textKind] })],
);
