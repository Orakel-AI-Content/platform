import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { contentVersions, taxonomies } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import { submitForReview, updateContent } from '../../src/domain/content/contents.ts';
import {
  acceptTaxonomySuggestion,
  createTaxonomy,
  type TaxonomySuggestion,
} from '../../src/domain/content/taxonomies.ts';
import { importSnapshot } from '../../src/domain/import/import-snapshot.ts';
import { unresolvedPendingChangeIds } from '../../src/domain/sites/sites.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

// Aceitar na revisão a categoria ou tag sugerida pela produção (#1178, workspace#171): cria ou
// reaproveita a taxonomia e a aplica pela correção em revisão, tudo ou nada.

let db: Db;
let close: () => Promise<void>;
const SITE = 'exemplo-a';
const REVISOR: Actor = { email: 'revisor@orakel.local', roles: ['revisor'] };
const EDITOR: Actor = { email: 'editor@orakel.local', roles: ['editor'] };

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  const imported = await importSnapshot(db, SYSTEM_ACTOR, await readFixture(SITE));
  if (!imported.ok) throw new Error(JSON.stringify(imported.issues));
  await inReview();
});

async function versions(contentId = 1) {
  return db
    .select()
    .from(contentVersions)
    .where(and(eq(contentVersions.siteId, SITE), eq(contentVersions.contentId, contentId)))
    .orderBy(asc(contentVersions.version));
}

/** Conteúdo 1 da fixture (taxonomias 1, 2 e 3) com a versão 2 em revisão, sem a tag 2. */
async function inReview() {
  const data = (await versions()).at(-1)!.data;
  const edited = await db.transaction((tx) =>
    updateContent(tx, SYSTEM_ACTOR, SITE, 1, { ...data, taxonomyIds: [1, 3] }),
  );
  if (!edited.ok) throw new Error(JSON.stringify(edited.issues));
  const sent = await db.transaction((tx) => submitForReview(tx, SYSTEM_ACTOR, SITE, 1));
  if (!sent.ok) throw new Error(JSON.stringify(sent.issues));
}

const accept = (suggestion: TaxonomySuggestion, actor = REVISOR, version = 2) =>
  db.transaction((tx) => acceptTaxonomySuggestion(tx, actor, SITE, 1, version, suggestion));

const siteTaxonomies = () =>
  db
    .select({
      id: taxonomies.id,
      kind: taxonomies.kind,
      slug: taxonomies.slug,
      name: taxonomies.name,
    })
    .from(taxonomies)
    .where(eq(taxonomies.siteId, SITE))
    .orderBy(asc(taxonomies.id));

describe('aceitar taxonomia sugerida na revisão (#1178)', () => {
  it('cria a taxonomia com slug do nome, registra a pendência e a aplica na N+1 em revisão', async () => {
    const pending = await unresolvedPendingChangeIds(db, SITE);

    const result = await accept({ kind: 'tag', name: '  Café da Manhã ' });

    expect(result).toEqual({ ok: true, value: { taxonomyId: 4, created: true, version: 3 } });
    expect((await siteTaxonomies()).at(-1)).toEqual({
      id: 4,
      kind: 'tag',
      slug: 'cafe-da-manha',
      name: 'Café da Manhã',
    });
    const rows = await versions();
    expect(rows.map((row) => [row.version, row.status, row.createdBy])).toEqual([
      [1, 'publicado', 'system'],
      [2, 'substituido', 'system'],
      [3, 'em_revisao', REVISOR.email],
    ]);
    expect(rows[2]?.data.taxonomyIds).toEqual([1, 3, 4]);
    // A taxonomia nova e a N+1 do conteúdo: as duas viram mudança pendente do site.
    const after = await unresolvedPendingChangeIds(db, SITE);
    expect(after.length).toBe(pending.length + 2);
  });

  it('com taxonomia do mesmo tipo e nome (sem diferenciar maiúsculas), só aplica a existente', async () => {
    const result = await accept({ kind: 'tag', name: 'INICIANTES' });

    expect(result).toEqual({ ok: true, value: { taxonomyId: 2, created: false, version: 3 } });
    expect(await siteTaxonomies()).toHaveLength(3);
    expect((await versions()).at(-1)?.data.taxonomyIds).toEqual([1, 3, 2]);
  });

  it('mesmo nome em outro tipo não conta: cria a do tipo pedido', async () => {
    const result = await accept({ kind: 'category', name: 'Iniciantes' });

    expect(result).toMatchObject({ ok: true, value: { taxonomyId: 4, created: true } });
    expect((await siteTaxonomies()).at(-1)).toMatchObject({ kind: 'category', slug: 'iniciantes' });
  });

  it('a já aplicada é recusada sem gravar nada', async () => {
    const result = await accept({ kind: 'category', name: 'Guias' });

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'taxonomy.already_applied' }] });
    expect(await versions()).toHaveLength(2);
  });

  it('nome novo com slug já ocupado no tipo é recusado e não deixa resto', async () => {
    const result = await accept({ kind: 'tag', name: 'Iniciantes!' });

    // "Iniciantes!" não é o mesmo nome de "Iniciantes", mas dá o mesmo slug.
    expect(result).toMatchObject({ ok: false, issues: [{ code: 'taxonomy.slug_exists' }] });
    expect(await siteTaxonomies()).toHaveLength(3);
    expect(await versions()).toHaveLength(2);
  });

  it('nome sem letras nem números é recusado', async () => {
    const result = await accept({ kind: 'tag', name: '!!!' });

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'taxonomy.slug_empty' }] });
    expect(await siteTaxonomies()).toHaveLength(3);
  });

  it('versão que não é a em revisão é recusada sem criar a taxonomia', async () => {
    const result = await accept({ kind: 'tag', name: 'Nova' }, REVISOR, 1);

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'review.not_latest' }] });
    expect(await siteTaxonomies()).toHaveLength(3);
    expect(await versions()).toHaveLength(2);
  });

  it('sem content.amend é recusado, e o revisor continua sem criar pela tela de taxonomias', async () => {
    expect(await accept({ kind: 'tag', name: 'Nova' }, EDITOR)).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    expect(
      await db.transaction((tx) =>
        createTaxonomy(tx, REVISOR, SITE, { kind: 'tag', slug: 'nova', name: 'Nova' }),
      ),
    ).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
    expect(await siteTaxonomies()).toHaveLength(3);
  });
});
