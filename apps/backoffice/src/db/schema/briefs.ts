import { PRODUCTION_STOP_REASONS } from '@orakel/generator-contract';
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
 * desfecho (com o motivo, na parada), conteúdo entregue e descarte são preenchidos pelas fatias
 * seguintes da Story; o desfecho, pela leitura da situação (`domain/briefs/brief-state.ts`).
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
    /** Motivo da parada, gravado com o desfecho `stopped` (`ProductionStopReason`). */
    stopReason: text({ enum: PRODUCTION_STOP_REASONS }),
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
    check(
      'briefs_stop_reason_check',
      sql`(${t.outcome} = 'stopped' and ${t.stopReason} is not null and ${t.stopReason} in ('attempts_exhausted', 'cost_ceiling', 'stalled')) or (${t.outcome} is distinct from 'stopped' and ${t.stopReason} is null)`,
    ),
  ],
);

/** Tipo do anexo da pauta: anotação, link (URL `http(s)`) ou texto de referência. */
export const BRIEF_ATTACHMENT_KINDS = ['note', 'link', 'reference'] as const;

/**
 * Anexos da pauta (workspace#169, R2): sempre texto, lidos na ordem de criação. Os tetos de
 * quantidade e tamanho são do `@orakel/generator-contract` e ficam no domínio, para mudar o teto
 * não pedir migração. Excluir a pauta leva os anexos (cascade), inclusive na limpeza do E2E.
 * O texto de referência enviado como arquivo `.txt`/`.md` guarda o nome dele; o arquivo não.
 */
export const briefAttachments = pgTable(
  'brief_attachments',
  {
    id: serial().primaryKey(),
    briefId: integer()
      .notNull()
      .references(() => briefs.id, { onDelete: 'cascade' }),
    kind: text({ enum: BRIEF_ATTACHMENT_KINDS }).notNull(),
    value: text().notNull(),
    /** Nome do arquivo de onde veio o texto de referência, quando enviado como arquivo. */
    fileName: text(),
    /** E-mail de quem acrescentou. */
    createdBy: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('brief_attachments_brief_idx').on(t.briefId),
    check('brief_attachments_kind_check', sql`${t.kind} in ('note', 'link', 'reference')`),
    check(
      'brief_attachments_file_name_check',
      sql`${t.fileName} is null or ${t.kind} = 'reference'`,
    ),
  ],
);
