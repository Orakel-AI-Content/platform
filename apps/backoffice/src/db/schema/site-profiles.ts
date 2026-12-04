import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';

import { sites } from './sites.ts';

/**
 * Perfil do site para a geração (workspace#165, R1): uma linha por site, sem versão, que
 * substitui o contexto editorial. Não vai para o site: fora do snapshot, sem mudança pendente.
 * Texto vazio é seção não preenchida. A ficha de fatos fica em três campos, juntados com
 * rótulo só no pedido ao motor; a descrição curta é guardada aqui e não vai às receitas.
 */
export const siteProfiles = pgTable('site_profiles', {
  siteId: text()
    .primaryKey()
    .references(() => sites.id),
  description: text().notNull().default(''),
  themeAudience: text().notNull().default(''),
  editorialStyle: text().notNull().default(''),
  seo: text().notNull().default(''),
  monetization: text().notNull().default(''),
  visualStyle: text().notNull().default(''),
  factResponsible: text().notNull().default(''),
  factContact: text().notNull().default(''),
  factServices: text().notNull().default(''),
  /** E-mail de quem salvou por último. */
  updatedBy: text().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
