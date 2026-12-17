import { readFile } from 'node:fs/promises';

import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { contents, contentVersions, reviews } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import { submitForReview, updateContent } from '../../src/domain/content/contents.ts';
import { importSnapshot } from '../../src/domain/import/import-snapshot.ts';
import { returnVersion } from '../../src/domain/reviews/reviews.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

// Fim da geração antiga (workspace#188): a 0053 apaga `generation_runs`, `review_opinions` e
// `editorial_contexts`, e os artigos gerados antes ficam com as versões e as revisões. O
// setupDatabase já migrou até o fim: o teste recria as três tabelas com as migrações que as
// criaram, grava um histórico antigo e roda de novo os comandos da 0053, como o db:migrate
// faria no banco de produção.

let db: Db;
let close: () => Promise<void>;
const SITE = 'exemplo-a';
const revisor: Actor = { email: 'revisor@orakel.local', roles: ['revisor'] };
const OLD_TABLES = ['generation_runs', 'review_opinions', 'editorial_contexts'];

async function run(file: string): Promise<void> {
  const migration = await readFile(new URL(`../../drizzle/${file}`, import.meta.url), 'utf8');
  for (const statement of migration.split('--> statement-breakpoint')) {
    await db.execute(sql.raw(statement));
  }
}

/** As três tabelas como estavam antes da 0053, com as FKs para versões e revisões. */
async function recreateOldTables(): Promise<void> {
  for (const file of [
    '0012_contextos_editoriais.sql',
    '0013_execucoes_de_geracao.sql',
    '0033_correcao_automatica.sql',
    '0034_parecer_da_revisao.sql',
  ]) {
    await run(file);
  }
}

async function existing(): Promise<string[]> {
  const found: string[] = [];
  for (const table of OLD_TABLES) {
    const { rows } = await db.execute<{ name: string | null }>(
      sql`select to_regclass(${`public.${table}`})::text as name`,
    );
    if (rows[0]?.name != null) found.push(table);
  }
  return found;
}

const history = async () => ({
  contents: await db.select().from(contents).orderBy(asc(contents.id)),
  versions: await db
    .select()
    .from(contentVersions)
    .orderBy(asc(contentVersions.contentId), asc(contentVersions.version)),
  reviews: await db.select().from(reviews).orderBy(asc(reviews.id)),
});

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  // Uma execução interrompida deixaria as tabelas recriadas, fora do truncate do helper.
  await db.execute(sql.raw(`drop table if exists ${OLD_TABLES.join(', ')} cascade`));
  await resetDatabase(db);
  const imported = await importSnapshot(db, SYSTEM_ACTOR, await readFixture(SITE));
  if (!imported.ok) throw new Error(JSON.stringify(imported.issues));
});

describe('migração que apaga a geração antiga (0053)', () => {
  it('o banco migrado não tem mais as três tabelas', async () => {
    expect(await existing()).toEqual([]);
  });

  it('conteúdo com execução e parecer antigos mantém as versões e as revisões', async () => {
    const [base] = await db
      .select({ data: contentVersions.data })
      .from(contentVersions)
      .where(and(eq(contentVersions.siteId, SITE), eq(contentVersions.contentId, 1)))
      .orderBy(asc(contentVersions.version));
    if (base === undefined) throw new Error('conteúdo 1 sem versão');
    const edited = await db.transaction((tx) =>
      updateContent(tx, SYSTEM_ACTOR, SITE, 1, { ...base.data, title: 'Guia revisado' }),
    );
    if (!edited.ok) throw new Error(JSON.stringify(edited.issues));
    const submitted = await db.transaction((tx) => submitForReview(tx, SYSTEM_ACTOR, SITE, 1));
    if (!submitted.ok) throw new Error(JSON.stringify(submitted.issues));
    const { version } = submitted.value;
    const returned = await db.transaction((tx) =>
      returnVersion(tx, revisor, SITE, 1, version, 'Corrija a fonte.'),
    );
    if (!returned.ok) throw new Error(JSON.stringify(returned.issues));
    const { reviewId } = returned.value;

    await recreateOldTables();
    await db.execute(sql`insert into editorial_contexts (site_id, version, body, created_by)
      values (${SITE}, 1, 'Tom leve.', 'editor@exemplo.com')`);
    await db.execute(sql`insert into generation_runs
      (site_id, kind, editorial_context_version, created_by, status, content_id, base_version,
       review_id, provider, model, input_tokens, output_tokens, cost_usd, duration_ms, finished_at)
      values (${SITE}, 'correcao', 1, 'revisor@orakel.local', 'ok', 1, ${version}, ${reviewId},
       'anthropic', 'modelo', 100, 200, 0.01, 1500, now())`);
    await db.execute(sql`insert into review_opinions
      (site_id, content_id, version, status, opinion, editorial_context_version, finished_at)
      values (${SITE}, 1, ${version}, 'ok', '{"points":[]}'::jsonb, 1, now())`);
    expect(await existing()).toEqual(OLD_TABLES);
    const before = await history();

    await run('0053_apaga_geracao_antiga.sql');

    expect(await existing()).toEqual([]);
    expect(await history()).toEqual(before);
    expect(before.versions.some((v) => v.contentId === 1 && v.version === version)).toBe(true);
    expect(before.reviews.some((r) => r.id === reviewId)).toBe(true);
  });
});
