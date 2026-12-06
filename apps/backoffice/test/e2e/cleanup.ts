import { sql } from 'drizzle-orm';

import { createDb, createPool } from '../../src/db/client.ts';
import { getDatabaseUrl } from '../../src/env.ts';

// Limpeza dos sites que o E2E cadastra no banco local (e2e-<timestamp>): sem ela, cada
// rodada deixa sites pausados na lista. O produto não remove sites; aqui é direto no banco.

/**
 * Tabelas com chave estrangeira para `sites`, das dependentes para as de que dependem. O
 * contrato `e2e-cleanup.contract.test.ts` confere a lista contra o catálogo do Postgres: uma
 * tabela fora dela faz o `delete from sites` falhar e desfaz a limpeza inteira (#145).
 */
export const SITE_TABLES = [
  'release_rollout_sites',
  'builds',
  'site_events',
  'infra_runs',
  'briefs',
  'content_link_results',
  'content_link_checks',
  'correction_requests',
  'review_assessments',
  'review_opinions',
  'review_confirmations',
  'reviews',
  'publications',
  'pending_changes',
  'content_versions',
  'contents',
  'redirects',
  'media_variants',
  'media',
  'media_uploads',
  'menus',
  'taxonomies',
  'authors',
  'site_sequences',
  'site_policy_triggers',
  'generation_runs',
  'editorial_contexts',
  'site_profiles',
  'generation_paces',
  'generation_rounds',
  'site_extra_instructions',
  'audience_daily_site',
  'audience_daily_article',
  'site_configs',
];

/**
 * Remove os sites, tudo o que pertence a eles e o build agendado. Pool próprio: o do processo
 * pode já ter sido encerrado por outro spec (o da mídia encerra no afterAll).
 */
export async function removeSites(siteIds: readonly string[]): Promise<void> {
  if (siteIds.length === 0) return;
  const ids = [...siteIds];
  // Só a DATABASE_URL (#145): uma variável do app ausente no `.env.local` não pode impedir a
  // limpeza e deixar os sites da rodada no banco.
  const pool = createPool(getDatabaseUrl());
  try {
    await createDb(pool).transaction(async (tx) => {
      // Um lote de reaplicação que a rodada deixou aberto (o teste caiu no meio) travaria os
      // próximos: só há um aberto por vez, e o produto não cancela lote. `infra_batches` não
      // tem site_id; o lote é dos sites pelas execuções, que saem logo abaixo.
      await tx.execute(sql`
        update infra_batches set state = 'interrompido', finished_at = now()
        where state in ('planejando', 'aguardando_confirmacao', 'aplicando')
          and id in (select batch_id from infra_runs where site_id in ${ids})`);
      for (const table of SITE_TABLES) {
        await tx.execute(sql`delete from ${sql.identifier(table)} where site_id in ${ids}`);
      }
      await tx.execute(sql`delete from sites where id in ${ids}`);
      for (const id of ids)
        await tx.execute(sql`select graphile_worker.remove_job(${`build:${id}`})`);
    });
  } finally {
    await pool.end();
  }
}
