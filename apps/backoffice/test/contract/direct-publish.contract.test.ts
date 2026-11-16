import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { contentVersions, publications, reviews, sites } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import { submitForReview, updateContent } from '../../src/domain/content/contents.ts';
import { importSnapshot } from '../../src/domain/import/import-snapshot.ts';
import { createAndPublish, updateAndPublish } from '../../src/domain/publications/direct.ts';
import { unresolvedPendingChangeIds } from '../../src/domain/sites/sites.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

// Salvar e publicar sem revisão (ADR 0025): quem edita e publica grava a versão e a leva ao ar
// numa transação só, com o limite diário e o transbordo da publicação.

let db: Db;
let close: () => Promise<void>;

const SITE = 'exemplo-a';
const NOW = new Date('2026-11-16T15:00:00Z');
const as = (role: Actor['roles'][number]): Actor => ({
  email: `${role}@orakel.local`,
  roles: [role],
});
const ADMIN = as('admin');

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  const imported = await importSnapshot(db, SYSTEM_ACTOR, await readFixture(SITE));
  if (!imported.ok) throw new Error(JSON.stringify(imported.issues));
  await db.execute(sql`delete from graphile_worker._private_jobs`);
});

async function versions(contentId: number) {
  return db
    .select()
    .from(contentVersions)
    .where(and(eq(contentVersions.siteId, SITE), eq(contentVersions.contentId, contentId)))
    .orderBy(asc(contentVersions.version));
}

async function latestData(contentId: number) {
  const last = (await versions(contentId)).at(-1);
  if (last === undefined) throw new Error(`conteúdo ${contentId} sem versão`);
  return last.data;
}

const update = async (contentId: number, actor = ADMIN, title?: string) => {
  const data = await latestData(contentId);
  return db.transaction((tx) =>
    updateAndPublish(
      tx,
      actor,
      SITE,
      contentId,
      { ...data, title: title ?? `${data.title} (direto)` },
      undefined,
      { now: NOW },
    ),
  );
};

// Direto na coluna: o setter da aba recusa o `0`, que bloqueia as publicações do site.
const setSiteLimit = (limit: number | null) =>
  db.update(sites).set({ dailyPublishLimit: limit }).where(eq(sites.id, SITE));

describe('salvar e publicar na edição', () => {
  it('grava a N+1 e a publica: sem revisão, com a linha em publications e a mudança pendente', async () => {
    const before = await versions(1);
    const pending = await unresolvedPendingChangeIds(db, SITE);

    const result = await update(1);

    const version = before.length + 1;
    expect(result).toMatchObject({
      ok: true,
      value: { id: 1, version, created: true, outcome: 'published', at: NOW, overflowed: false },
    });
    const after = await versions(1);
    expect(after.at(-1)).toMatchObject({ version, status: 'publicado' });
    // A publicada antes vai para o histórico.
    expect(after.filter((v) => v.status === 'publicado')).toHaveLength(1);
    expect(await db.select().from(reviews)).toEqual([]);
    expect(await db.select().from(publications)).toMatchObject([
      { contentId: 1, version, publishedBy: 'admin@orakel.local', scheduledFor: null },
    ]);
    expect((await unresolvedPendingChangeIds(db, SITE)).length).toBeGreaterThan(pending.length);
  });

  it('sem alteração, publica o rascunho mais recente sem gravar outra versão', async () => {
    const data = await latestData(1);
    const saved = await db.transaction((tx) =>
      updateContent(tx, ADMIN, SITE, 1, { ...data, title: 'Rascunho' }),
    );
    if (!saved.ok) throw new Error(JSON.stringify(saved.issues));

    const result = await update(1, ADMIN, 'Rascunho');

    expect(result).toMatchObject({
      ok: true,
      value: { version: saved.value.version, created: false, outcome: 'published' },
    });
    expect((await versions(1)).at(-1)).toMatchObject({
      version: saved.value.version,
      status: 'publicado',
    });
  });

  it('a versão em revisão também pode ir direto ao ar', async () => {
    const data = await latestData(1);
    const saved = await db.transaction((tx) =>
      updateContent(tx, ADMIN, SITE, 1, { ...data, title: 'Em revisão' }),
    );
    if (!saved.ok) throw new Error(JSON.stringify(saved.issues));
    await db.transaction((tx) => submitForReview(tx, ADMIN, SITE, 1));

    const result = await update(1, ADMIN, 'Em revisão');

    expect(result).toMatchObject({ ok: true, value: { created: false, outcome: 'published' } });
    expect((await versions(1)).at(-1)?.status).toBe('publicado');
  });

  it('sem alteração e com a mais recente no ar, recusa: nada a publicar', async () => {
    const before = await versions(1);
    const data = await latestData(1);

    const result = await db.transaction((tx) =>
      updateAndPublish(tx, ADMIN, SITE, 1, data, undefined, { now: NOW }),
    );

    expect(result).toMatchObject({
      ok: false,
      issues: [{ code: 'publication.nothing_to_publish' }],
    });
    expect(await versions(1)).toEqual(before);
  });

  it('exige content.write e content.publish: editor e revisor são recusados, sem gravar', async () => {
    const before = await versions(1);
    for (const role of ['editor', 'revisor'] as const) {
      const result = await update(1, as(role));
      expect(result).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
    }
    expect(await versions(1)).toEqual(before);
    expect(await db.select().from(publications)).toEqual([]);
  });

  it('com o limite do dia atingido, agenda na próxima vaga, no mesmo horário', async () => {
    await setSiteLimit(1);
    const first = await update(1);
    expect(first).toMatchObject({ ok: true, value: { outcome: 'published' } });

    const result = await update(2);

    expect(result).toMatchObject({
      ok: true,
      value: {
        outcome: 'scheduled',
        overflowed: true,
        at: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
      },
    });
    expect((await versions(2)).at(-1)?.status).toBe('agendado');
  });

  it('sem vaga no horizonte (limite 0), recusa e desfaz a versão gravada', async () => {
    await setSiteLimit(0);
    const before = await versions(1);

    const result = await update(1);

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'publication.no_slot' }] });
    expect(await versions(1)).toEqual(before);
  });
});

describe('salvar e publicar na criação', () => {
  it('cria a versão 1 já publicada', async () => {
    const data = await latestData(1);

    const result = await db.transaction((tx) =>
      createAndPublish(
        tx,
        ADMIN,
        SITE,
        { ...data, slug: 'direto-ao-ar', title: 'Direto ao ar' },
        undefined,
        { now: NOW },
      ),
    );

    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.value).toMatchObject({ version: 1, created: true, outcome: 'published' });
    expect(await versions(result.value.id)).toMatchObject([{ version: 1, status: 'publicado' }]);
  });

  it('recusa da validação: nada é criado', async () => {
    const data = await latestData(1);

    const result = await db.transaction((tx) =>
      createAndPublish(tx, ADMIN, SITE, { ...data, title: '' }, undefined, { now: NOW }),
    );

    expect(result.ok).toBe(false);
    expect(await db.select().from(publications)).toEqual([]);
  });
});
