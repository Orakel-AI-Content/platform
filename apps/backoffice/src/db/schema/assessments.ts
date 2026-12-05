import type { ArticleAssessment } from '@orakel/generator-contract';
import {
  foreignKey,
  jsonb,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { contentVersions } from './content.ts';
import { sites } from './sites.ts';

/**
 * Avaliação automática de uma versão (workspace#172): a nota, os motivos por critério, os
 * pontos do parecer e os sinais de manipulação que o motor entrega junto com o artigo, gravados
 * na transação que cria a versão em revisão. O Backoffice só guarda o que o motor entregou,
 * validado pelo `ArticleAssessmentSchema` do contrato; o custo da chamada fica no motor.
 * Operacional: fora do snapshot, sem mudança pendente. Só informa: nunca aprova, devolve nem
 * impede a aprovação (RN-GEN-02). `copiedFromVersion` marca a avaliação herdada de uma correção
 * feita à mão na revisão: a cópia da versão de origem, sem nova chamada ao motor.
 */
export const reviewAssessments = pgTable(
  'review_assessments',
  {
    siteId: text()
      .notNull()
      .references(() => sites.id),
    contentId: integer().notNull(),
    version: integer().notNull(),
    assessment: jsonb().$type<ArticleAssessment>().notNull(),
    copiedFromVersion: integer(),
    recordedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.contentId, t.version] }),
    foreignKey({
      name: 'review_assessments_version_fk',
      columns: [t.siteId, t.contentId, t.version],
      foreignColumns: [contentVersions.siteId, contentVersions.contentId, contentVersions.version],
    }),
  ],
);
