import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

import { sites } from './sites.ts';

/**
 * Ritmo da geração diária do site (workspace#170, R1 e R3): uma linha por site, no molde de
 * `site_profiles`. Não vai para o site: fora do snapshot, sem mudança pendente. Site sem linha
 * vale os padrões (ativa, 1 por dia, teto 5), os mesmos dos `default` abaixo, para a primeira
 * gravação de um campo só herdar os outros. A pausa é da geração, separada de `sites.state`.
 */
export const generationPaces = pgTable(
  'generation_paces',
  {
    siteId: text()
      .primaryKey()
      .references(() => sites.id),
    /** Artigos disparados por rodada diária. */
    dailyCount: integer().notNull().default(1),
    /** Teto da fila de revisão: no teto ou acima, a rodada não dispara. */
    reviewQueueLimit: integer().notNull().default(5),
    paused: boolean().notNull().default(false),
    /** E-mail de quem salvou por último. */
    updatedBy: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('generation_paces_daily_count_check', sql`${t.dailyCount} >= 0`),
    check('generation_paces_review_queue_limit_check', sql`${t.reviewQueueLimit} >= 0`),
  ],
);
