import { sql } from 'drizzle-orm';
import { check, date, integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

import { sites } from './sites.ts';

/**
 * Desfecho da rodada diária num site (workspace#170, R2). `em_andamento` só enquanto a rodada
 * dispara: a linha é reivindicada antes do primeiro disparo e fechada depois do último.
 */
export const GENERATION_ROUND_RESULTS = [
  'em_andamento',
  'gerou',
  'pausada',
  'teto',
  'sem_pautas',
  'pautas_insuficientes',
  'falha_motor',
] as const;

/**
 * Rodadas da geração diária: uma linha por site e dia de America/Sao_Paulo. A chave impede a
 * segunda rodada do mesmo dia de disparar de novo: quem chega depois encontra a linha e pula o
 * site. Não vai para o site: fora do snapshot, sem mudança pendente.
 */
export const generationRounds = pgTable(
  'generation_rounds',
  {
    siteId: text()
      .notNull()
      .references(() => sites.id),
    /** Dia da rodada em America/Sao_Paulo. */
    day: date({ mode: 'string' }).notNull(),
    result: text({ enum: GENERATION_ROUND_RESULTS }).notNull(),
    /** Pautas disparadas na rodada. */
    dispatchedCount: integer().notNull().default(0),
    /** Mensagem da recusa ou do erro, com o desfecho `falha_motor`. */
    failure: text(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.day] }),
    check('generation_rounds_dispatched_count_check', sql`${t.dispatchedCount} >= 0`),
  ],
);
