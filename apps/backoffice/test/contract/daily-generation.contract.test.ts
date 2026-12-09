import type { ProduceArticleRequest } from '@orakel/generator-contract';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { authors, briefs, contentVersions, generationRounds } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import { createBrief, discardBrief, retryBrief } from '../../src/domain/briefs/briefs.ts';
import { importSnapshot } from '../../src/domain/import/import-snapshot.ts';
import { getLastRound, runDailyRound } from '../../src/domain/briefs/daily-round.ts';
import type { ArticleProducer } from '../../src/domain/briefs/dispatch.ts';
import { savePace, setPaused } from '../../src/domain/briefs/pace.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

// Rodada diária (platform#1158): decisão por site com o ritmo lido na hora, disparo na ordem
// da fila, uma rodada por site e dia de São Paulo, e falha de um site sem parar os outros.

let db: Db;
let close: () => Promise<void>;

const A = 'exemplo-a';
const B = 'exemplo-b';
const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const NOW = new Date('2026-12-06T09:00:00Z');

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  for (const site of [A, B]) {
    const imported = await importSnapshot(db, SYSTEM_ACTOR, await readFixture(site));
    if (!imported.ok) throw new Error(JSON.stringify(imported.issues));
  }
  // Ritmo de ninguém: todo site começa ativo, 1 por dia, teto 5; B fica pausado nos testes que
  // não falam dele, para a rodada olhar só para A.
  await db.transaction((tx) => setPaused(tx, editor, B, true));
});

/** Motor que aceita e devolve um id de produção novo a cada pedido, único no teste todo. */
let next = 0;
const accepting = () =>
  vi.fn<ArticleProducer>(() =>
    Promise.resolve({ ok: true, value: { productionId: `prod-${++next}` } }),
  );

async function newBriefs(site: string, topics: string[]): Promise<number[]> {
  const [author] = await db
    .select({ id: authors.id })
    .from(authors)
    .where(eq(authors.siteId, site))
    .limit(1);
  if (author === undefined) throw new Error(`fixture ${site} sem autor`);
  const ids: number[] = [];
  for (const topic of topics) {
    const created = await db.transaction((tx) =>
      createBrief(tx, editor, site, { topic, authorId: author.id }),
    );
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    ids.push(created.value.id);
  }
  return ids;
}

const pace = (site: string, dailyCount: number, reviewQueueLimit: number) =>
  db.transaction((tx) => savePace(tx, editor, site, { dailyCount, reviewQueueLimit }));

/** Põe em revisão a versão mais recente de `count` conteúdos do site. */
async function fillReviewQueue(site: string, count: number): Promise<void> {
  const rows = await db.execute<{ content_id: number; version: number }>(sql`
    select distinct on (content_id) content_id, version from content_versions
    where site_id = ${site} order by content_id, version desc limit ${count}`);
  if (rows.rows.length < count) throw new Error(`fixture ${site} com menos de ${count} conteúdos`);
  for (const row of rows.rows) {
    await db
      .update(contentVersions)
      .set({ status: 'em_revisao' })
      .where(
        and(
          eq(contentVersions.siteId, site),
          eq(contentVersions.contentId, row.content_id),
          eq(contentVersions.version, row.version),
        ),
      );
  }
}

const dispatched = async (site: string) =>
  (
    await db
      .select({ id: briefs.id })
      .from(briefs)
      .where(and(eq(briefs.siteId, site), isNotNull(briefs.productionId)))
      .orderBy(asc(briefs.id))
  ).map((row) => row.id);

const round = async (site: string) =>
  (
    await db
      .select({
        day: generationRounds.day,
        result: generationRounds.result,
        dispatchedCount: generationRounds.dispatchedCount,
        failure: generationRounds.failure,
      })
      .from(generationRounds)
      .where(eq(generationRounds.siteId, site))
  )[0];

const run = (produce: ArticleProducer | null = accepting(), now = NOW) =>
  runDailyRound(db, { produce, pipelineId: 'example', now });

describe('rodada diária da geração', () => {
  it('dispara as N primeiras pautas na ordem da fila e grava "gerou" com N', async () => {
    const ids = await newBriefs(A, ['Primeira', 'Segunda', 'Terceira']);
    await pace(A, 2, 5);
    const produce = accepting();
    const report = await run(produce);

    expect(await dispatched(A)).toEqual(ids.slice(0, 2));
    expect(produce.mock.calls.map(([request]: [ProduceArticleRequest]) => request.brief)).toEqual([
      'Primeira',
      'Segunda',
    ]);
    expect(await round(A)).toEqual({
      day: '2026-12-06',
      result: 'gerou',
      dispatchedCount: 2,
      failure: null,
    });
    expect(report.errors).toEqual([]);
  });

  it('abaixo do teto dispara a quantidade inteira, mesmo passando do teto', async () => {
    await newBriefs(A, ['Um', 'Dois', 'Três']);
    await pace(A, 3, 2);
    await fillReviewQueue(A, 1);
    await run();
    expect(await round(A)).toMatchObject({ result: 'gerou', dispatchedCount: 3 });
  });

  it('com a fila de revisão no teto, não dispara e grava "teto"', async () => {
    await newBriefs(A, ['Um']);
    await pace(A, 1, 2);
    await fillReviewQueue(A, 2);
    const produce = accepting();
    await run(produce);
    expect(produce).not.toHaveBeenCalled();
    expect(await round(A)).toMatchObject({ result: 'teto', dispatchedCount: 0 });
  });

  it('com a fila de pautas vazia, grava "sem pautas"', async () => {
    const produce = accepting();
    await run(produce);
    expect(produce).not.toHaveBeenCalled();
    expect(await round(A)).toMatchObject({ result: 'sem_pautas', dispatchedCount: 0 });
  });

  it('com menos pautas que N, dispara as que há e grava "pautas insuficientes"', async () => {
    await newBriefs(A, ['Um', 'Dois']);
    await pace(A, 5, 10);
    await run();
    expect(await round(A)).toMatchObject({ result: 'pautas_insuficientes', dispatchedCount: 2 });
  });

  it('com a geração pausada, não dispara e grava "pausada"', async () => {
    await newBriefs(B, ['Um']);
    const produce = accepting();
    await run(produce);
    expect(produce).not.toHaveBeenCalled();
    expect(await round(B)).toMatchObject({ result: 'pausada', dispatchedCount: 0 });
  });

  it('o ritmo mudado depois de uma rodada vale na rodada seguinte', async () => {
    await newBriefs(A, ['Um', 'Dois', 'Três', 'Quatro']);
    await run();
    expect(await round(A)).toMatchObject({ result: 'gerou', dispatchedCount: 1 });

    await pace(A, 3, 5);
    await run(accepting(), new Date('2026-12-07T09:00:00Z'));
    expect(await dispatched(A)).toHaveLength(4);
  });

  it('rodar duas vezes no mesmo dia não dispara a quantidade duas vezes', async () => {
    await newBriefs(A, ['Um', 'Dois', 'Três']);
    await run();
    const again = await run(accepting(), new Date('2026-12-06T20:00:00Z'));
    expect(await dispatched(A)).toHaveLength(1);
    expect(again.sites).toContainEqual({ siteId: A, skipped: true });
  });

  it('a falha do motor num site grava o resultado dele e não impede os outros', async () => {
    await db.transaction((tx) => setPaused(tx, editor, B, false));
    await newBriefs(A, ['Um', 'Dois']);
    await newBriefs(B, ['Um', 'Dois']);
    await pace(A, 2, 5);
    await pace(B, 2, 5);
    // A é o primeiro na ordem dos sites: aceita a primeira pauta e cai na segunda.
    let calls = 0;
    const produce = vi.fn<ArticleProducer>((request) =>
      Promise.resolve(
        request.siteId === A && ++calls === 2
          ? { ok: false, error: { kind: 'unreachable', message: 'Motor fora do ar' } }
          : { ok: true, value: { productionId: `prod-${request.siteId}-${request.brief}` } },
      ),
    );
    await run(produce);

    expect(await round(A)).toMatchObject({
      result: 'falha_motor',
      dispatchedCount: 1,
      failure: 'Motor fora do ar',
    });
    expect(await round(B)).toMatchObject({ result: 'gerou', dispatchedCount: 2 });
  });

  it('um erro inesperado num site fecha a rodada dele e segue para o próximo', async () => {
    await db.transaction((tx) => setPaused(tx, editor, B, false));
    await newBriefs(A, ['Um']);
    await newBriefs(B, ['Um']);
    const produce = vi.fn<ArticleProducer>((request) =>
      request.siteId === A
        ? Promise.reject(new Error('quebrou'))
        : Promise.resolve({ ok: true, value: { productionId: 'prod-b' } }),
    );
    const report = await run(produce);

    expect(await round(A)).toMatchObject({ result: 'falha_motor', failure: 'quebrou' });
    expect(await round(B)).toMatchObject({ result: 'gerou', dispatchedCount: 1 });
    expect(report.errors.map((e) => e.siteId)).toEqual([A]);
    expect(await dispatched(A)).toEqual([]);
  });

  it('sem o motor configurado, grava "falha do motor" com o motivo', async () => {
    await newBriefs(A, ['Um']);
    await run(null);
    expect(await round(A)).toMatchObject({
      result: 'falha_motor',
      dispatchedCount: 0,
      failure: 'O motor de geração não está configurado no Backoffice',
    });
  });

  it('descartada ou já disparada, a pauta não entra na rodada', async () => {
    const [first, second] = await newBriefs(A, ['Um', 'Dois']);
    if (first === undefined || second === undefined) throw new Error('pautas não criadas');
    await db
      .update(briefs)
      .set({ discardedAt: new Date() })
      .where(inArray(briefs.id, [first]));
    await run();
    expect(await dispatched(A)).toEqual([second]);
  });
});

describe('pauta parada na rodada diária', () => {
  const stop = (id: number, productionId: string) =>
    db
      .update(briefs)
      .set({ productionId, outcome: 'stopped', stopReason: 'stalled' })
      .where(eq(briefs.id, id));

  it('sem a escolha da pessoa, a parada não entra; tentar de novo a devolve e descartar a tira', async () => {
    const [kept, retried, discarded] = await newBriefs(A, ['Parada', 'De novo', 'Descartada']);
    if (kept === undefined || retried === undefined || discarded === undefined) {
      throw new Error('pautas não criadas');
    }
    await stop(kept, 'p-parada');
    await stop(retried, 'p-velha');
    await stop(discarded, 'p-descartada');
    await db.transaction((tx) => retryBrief(tx, editor, A, retried));
    await db.transaction((tx) => discardBrief(tx, editor, A, discarded));
    await pace(A, 3, 5);
    const produce = accepting();
    await run(produce);

    expect(produce.mock.calls.map(([request]: [ProduceArticleRequest]) => request.brief)).toEqual([
      'De novo',
    ]);
    const [row] = await db
      .select({ productionId: briefs.productionId })
      .from(briefs)
      .where(eq(briefs.id, retried));
    expect(row?.productionId).toMatch(/^prod-/);
    const [parked] = await db
      .select({ productionId: briefs.productionId, outcome: briefs.outcome })
      .from(briefs)
      .where(eq(briefs.id, kept));
    expect(parked).toEqual({ productionId: 'p-parada', outcome: 'stopped' });
  });
});

describe('última rodada do site', () => {
  it('sem rodada, não há última', async () => {
    await expect(getLastRound(db, editor, A)).resolves.toEqual({ ok: true, value: null });
  });

  it('é a do dia mais recente do próprio site', async () => {
    await newBriefs(A, ['Primeira', 'Segunda']);
    await run(accepting(), new Date('2026-12-05T09:00:00Z'));
    await pace(A, 3, 5);
    await run(accepting(), NOW);
    await expect(getLastRound(db, editor, A)).resolves.toEqual({
      ok: true,
      value: { day: '2026-12-06', result: 'pautas_insuficientes', dispatchedCount: 1 },
    });
    await expect(getLastRound(db, editor, B)).resolves.toEqual({
      ok: true,
      value: { day: '2026-12-06', result: 'pausada', dispatchedCount: 0 },
    });
  });
});
