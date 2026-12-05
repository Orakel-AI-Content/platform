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

import { authors, contents } from './content.ts';
import { sites } from './sites.ts';

/** Desfecho final de uma produção no motor (`ProductionProgress.status` final). */
export const BRIEF_OUTCOMES = ['completed', 'stopped'] as const;

/**
 * Fila de pautas do site (workspace#169, R1 e R2): tema e autor, na ordem de `position` (desempate
 * por `id`). Não vai para o site: fora do snapshot, sem mudança pendente. A pauta aguarda enquanto
 * não tem produção nem descarte; só essa pode ser editada, excluída ou reordenada. Produção,
 * desfecho, conteúdo entregue e descarte são preenchidos pelas fatias seguintes da Story.
 */
export const briefs = pgTable(
  'briefs',
  {
    id: serial().primaryKey(),
    siteId: text()
      .notNull()
      .references(() => sites.id),
    topic: text().notNull(),
    /** Autor do artigo, no mesmo site. */
    authorId: integer().notNull(),
    /** Ordem na fila; sem restrição única, para reordenar trocando posições na transação. */
    position: integer().notNull(),
    /** Id da produção no motor, gravado no disparo. */
    productionId: text().unique(),
    /** Desfecho final da produção, gravado quando o motor o informa. */
    outcome: text({ enum: BRIEF_OUTCOMES }),
    /** Conteúdo entregue à revisão pela produção. */
    contentId: integer(),
    discardedAt: timestamp({ withTimezone: true }),
    /** E-mail de quem criou. */
    createdBy: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'briefs_author_fk',
      columns: [t.siteId, t.authorId],
      foreignColumns: [authors.siteId, authors.id],
    }),
    foreignKey({
      name: 'briefs_content_fk',
      columns: [t.siteId, t.contentId],
      foreignColumns: [contents.siteId, contents.id],
    }),
    index('briefs_site_position_idx').on(t.siteId, t.position),
    check(
      'briefs_outcome_check',
      sql`${t.outcome} is null or (${t.outcome} in ('completed', 'stopped') and ${t.productionId} is not null)`,
    ),
  ],
);
