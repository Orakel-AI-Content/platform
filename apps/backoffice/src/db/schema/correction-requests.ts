import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { contentVersions, reviews } from './content.ts';
import { sites } from './sites.ts';

/**
 * Pedido de correção ao motor (workspace#172, R4): um por devolução que pede a correção
 * automática, gravado na transação da devolução. O job `request-correction` pede ao motor a
 * produção no pipeline `correction` e grava o id dela; recusa do motor, ou motor não configurado,
 * fica em `failure`, e o artigo continua devolvido. A versão corrigida chega pela rota interna
 * de versões como a N+1 do `generator` sobre `baseVersion`. Operacional: fora do snapshot, sem
 * mudança pendente.
 */
export const correctionRequests = pgTable(
  'correction_requests',
  {
    id: serial().primaryKey(),
    siteId: text()
      .notNull()
      .references(() => sites.id),
    contentId: integer().notNull(),
    /** Versão devolvida, que a correção corrige. */
    baseVersion: integer().notNull(),
    /** A devolução que pediu a correção: uma correção por devolução. */
    reviewId: integer()
      .notNull()
      .unique()
      .references(() => reviews.id),
    /** Id da produção no motor, gravado quando o motor aceita o pedido. */
    productionId: text().unique(),
    /** Por que o pedido não chegou ao motor (`<código>: <mensagem>`); nulo enquanto não falha. */
    failure: text(),
    /** E-mail de quem devolveu pedindo a correção. */
    createdBy: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'correction_requests_version_fk',
      columns: [t.siteId, t.contentId, t.baseVersion],
      foreignColumns: [contentVersions.siteId, contentVersions.contentId, contentVersions.version],
    }),
    index('correction_requests_content_idx').on(t.siteId, t.contentId),
    check(
      'correction_requests_outcome_check',
      sql`${t.productionId} is null or ${t.failure} is null`,
    ),
  ],
);
