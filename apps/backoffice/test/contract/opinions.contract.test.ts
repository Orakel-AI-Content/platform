import type { Content } from '@orakel/content-model/v1';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { contentVersions, reviewOpinions } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import {
  amendInReview,
  createContent,
  submitForReview,
  updateContent,
} from '../../src/domain/content/contents.ts';
import { importSnapshot } from '../../src/domain/import/import-snapshot.ts';
import { assessmentFor } from '../../src/domain/reviews/assessments.ts';
import { listReviewOpinions } from '../../src/domain/reviews/opinions.ts';
import { returnVersion } from '../../src/domain/reviews/reviews.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

// Parecer da revisão sem a chamada própria do Backoffice (workspace#188): enviar, corrigir na
// revisão e reenviar não gravam parecer em `review_opinions` nem enfileiram `review-opinion`; a
// versão escrita à mão fica sem avaliação (parecer `ausente`). A lista de pareceres antigos
// (#796) ainda lê a tabela até sair com a tela `geracao` (#1311).

let db: Db;
let close: () => Promise<void>;
const SITE = 'exemplo-a';
const revisor: Actor = { email: 'revisor@orakel.local', roles: ['revisor'] };

type Target = { siteId: string; contentId: number; version: number };

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  const imported = await importSnapshot(db, SYSTEM_ACTOR, await readFixture(SITE));
  if (!imported.ok) throw new Error(JSON.stringify(imported.issues));
  vi.stubGlobal('fetch', () => Promise.reject(new Error('rede bloqueada no teste')));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function latest(contentId: number): Promise<Omit<Content, 'id'>> {
  const rows = await db
    .select()
    .from(contentVersions)
    .where(and(eq(contentVersions.siteId, SITE), eq(contentVersions.contentId, contentId)))
    .orderBy(asc(contentVersions.version));
  const row = rows.at(-1);
  if (row === undefined) throw new Error(`conteúdo ${contentId} sem versão`);
  return row.data;
}

/** Artigo criado na tela (não pelo gerador) e enviado para revisão. */
async function createAndSubmit(): Promise<Target> {
  const created = await db.transaction((tx) =>
    createContent(tx, SYSTEM_ACTOR, SITE, {
      kind: 'article',
      slug: 'escrito-a-mao',
      title: 'Escrito à mão',
      description: 'Um artigo escrito na tela.',
      authorIds: [],
      taxonomyIds: [],
      publishedAt: '2026-11-13T12:00:00-03:00',
      blocks: [
        {
          new: true,
          type: 'text',
          content: [
            { type: 'paragraph', children: [{ type: 'text', text: 'Primeira frase do artigo.' }] },
          ],
        },
      ],
    }),
  );
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  const submitted = await db.transaction((tx) =>
    submitForReview(tx, SYSTEM_ACTOR, SITE, created.value.id),
  );
  if (!submitted.ok) throw new Error(JSON.stringify(submitted.issues));
  return { siteId: SITE, contentId: created.value.id, version: submitted.value.version };
}

/** Conteúdo 1 com uma versão nova em revisão. */
async function submitContentOne(): Promise<Target> {
  const base = await latest(1);
  const edited = await db.transaction((tx) =>
    updateContent(tx, SYSTEM_ACTOR, SITE, 1, { ...base, title: 'Guia revisado' }),
  );
  if (!edited.ok) throw new Error(JSON.stringify(edited.issues));
  const submitted = await db.transaction((tx) => submitForReview(tx, SYSTEM_ACTOR, SITE, 1));
  if (!submitted.ok) throw new Error(JSON.stringify(submitted.issues));
  return { siteId: SITE, contentId: 1, version: submitted.value.version };
}

async function amend(target: Target, change: Partial<Omit<Content, 'id'>>) {
  const amended = await db.transaction(async (tx) =>
    amendInReview(tx, revisor, SITE, target.contentId, target.version, {
      ...(await latest(target.contentId)),
      ...change,
    }),
  );
  if (!amended.ok) throw new Error(JSON.stringify(amended.issues));
  expect(amended.value.created).toBe(true);
  return { ...target, version: amended.value.version };
}

/** Jobs do parecer antigo na fila do Graphile Worker, de qualquer versão. */
async function opinionJobs() {
  const { rows } = await db.execute(
    sql`select j.id from graphile_worker._private_jobs j
        join graphile_worker._private_tasks t on t.id = j.task_id
        where t.identifier = 'review-opinion'`,
  );
  return rows;
}

const opinionRows = () => db.select().from(reviewOpinions);

describe('parecer da revisão sem a chamada antiga (workspace#188)', () => {
  it('enviar um conteúdo criado na tela não grava parecer nem enfileira o job; fica sem avaliação', async () => {
    const target = await createAndSubmit();

    expect(await opinionRows()).toEqual([]);
    expect(await opinionJobs()).toEqual([]);
    expect(await assessmentFor(db, revisor, target)).toEqual({ ok: true, value: null });
  });

  it.each([
    ['que muda o texto', { title: 'Guia corrigido na revisão' }],
    ['que não muda o texto', { publishedAt: '2026-12-01T12:00:00-03:00' }],
  ])('a correção na revisão %s não grava parecer nem enfileira o job', async (_, change) => {
    const target = await submitContentOne();

    const next = await amend(target, change);

    expect(next.version).toBe(target.version + 1);
    expect(await opinionRows()).toEqual([]);
    expect(await opinionJobs()).toEqual([]);
    expect(await assessmentFor(db, revisor, next)).toEqual({ ok: true, value: null });
  });

  it('reenviar a versão devolvida não grava parecer nem enfileira o job', async () => {
    const target = await submitContentOne();
    const returned = await db.transaction((tx) =>
      returnVersion(tx, revisor, SITE, 1, target.version, 'Corrija a fonte.'),
    );
    expect(returned.ok).toBe(true);

    const again = await db.transaction((tx) => submitForReview(tx, SYSTEM_ACTOR, SITE, 1));

    expect(again.ok).toBe(true);
    expect(await opinionRows()).toEqual([]);
    expect(await opinionJobs()).toEqual([]);
  });
});

describe('lista de pareceres do site (#796)', () => {
  it('lista os pareceres antigos do site, o mais recente primeiro, com título, versão e o custo da chamada', async () => {
    const first = await submitContentOne();
    const copied = await amend(first, { publishedAt: '2026-12-01T12:00:00-03:00' });
    const older = new Date('2026-11-13T12:00:00Z');
    const newer = new Date('2026-11-14T12:00:00Z');
    await db.insert(reviewOpinions).values([
      {
        siteId: SITE,
        contentId: 1,
        version: first.version,
        status: 'ok',
        opinion: {},
        provider: 'fixture',
        model: 'fixture',
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.000035,
        durationMs: 12,
        requestedAt: older,
        finishedAt: older,
      },
      {
        siteId: SITE,
        contentId: 1,
        version: copied.version,
        status: 'pendente',
        requestedAt: newer,
      },
    ]);

    const listed = await listReviewOpinions(db, revisor, SITE);

    expect(listed).toEqual({
      ok: true,
      value: [
        expect.objectContaining({
          contentId: 1,
          contentTitle: 'Guia revisado',
          version: copied.version,
          status: 'pendente',
          costUsd: null,
        }),
        {
          contentId: 1,
          contentTitle: 'Guia revisado',
          version: first.version,
          status: 'ok',
          copiedFromVersion: null,
          provider: 'fixture',
          model: 'fixture',
          inputTokens: 100,
          outputTokens: 50,
          costUsd: 0.000035,
          durationMs: 12,
          requestedAt: older,
        },
      ],
    });
  });

  it('só devolve os pareceres do site pedido; sem site.read, recusa', async () => {
    const other = await importSnapshot(db, SYSTEM_ACTOR, await readFixture('exemplo-b'));
    if (!other.ok) throw new Error(JSON.stringify(other.issues));
    const target = await createAndSubmit();
    await db.insert(reviewOpinions).values({ ...target, status: 'pendente' });

    expect(await listReviewOpinions(db, revisor, 'exemplo-b')).toEqual({ ok: true, value: [] });
    const denied = await listReviewOpinions(db, { email: 'ninguem@orakel.local', roles: [] }, SITE);
    expect(denied.ok).toBe(false);
  });
});
