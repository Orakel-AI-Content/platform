import { RESOURCES } from '@orakel/content-model/v1';
import type { ProduceArticleRequest } from '@orakel/generator-contract';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { contentVersions, correctionRequests, generationRuns } from '../../src/db/schema/index.ts';
import { GENERATOR_ACTOR, SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import type { ArticleProducer } from '../../src/domain/briefs/dispatch.ts';
import type { ContentEdit } from '../../src/domain/content/contents.ts';
import { createForReview } from '../../src/domain/content/generated.ts';
import { saveExtraInstruction } from '../../src/domain/generation/extra-instructions.ts';
import {
  saveSiteProfile,
  SITE_PROFILE_FIELDS,
  type SiteProfileInput,
} from '../../src/domain/generation/site-profile.ts';
import { importSnapshot } from '../../src/domain/import/import-snapshot.ts';
import {
  enqueueCorrectionRequest,
  REQUEST_CORRECTION_TASK,
  requestCorrection,
} from '../../src/domain/reviews/correction-requests.ts';
import { pendingReturn, returnVersion } from '../../src/domain/reviews/reviews.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

// Pedido de correção ao motor (workspace#172, R4) no Postgres: a devolução grava o pedido e o
// job; o pedido ao motor sai uma vez por devolução, com a versão devolvida e o comentário, e a
// falha do motor fica no pedido, com o artigo devolvido. O motor é um dublê (`ArticleProducer`).

let db: Db;
let close: () => Promise<void>;

const SITE = 'exemplo-a';
const COMMENT = 'A temperatura da água está errada: use 92 °C.';
const revisor: Actor = { email: 'revisor@orakel.local', roles: ['revisor'] };
const editor: Actor = { email: 'editora@orakel.local', roles: ['editor'] };
const emptyProfile = Object.fromEntries(
  SITE_PROFILE_FIELDS.map((f) => [f, '']),
) as SiteProfileInput;

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  const imported = await importSnapshot(db, SYSTEM_ACTOR, await readFixture(SITE));
  if (!imported.ok) throw new Error(JSON.stringify(imported.issues));
});

/** Motor que aceita e devolve um id de produção novo a cada pedido. */
const accepting = () => {
  let next = 0;
  return vi.fn<ArticleProducer>(() =>
    Promise.resolve({ ok: true, value: { productionId: `prod-${++next}` } }),
  );
};

/** Artigo do gerador (versão 1 em revisão), a partir do conteúdo 1 do fixture. */
async function generated(): Promise<number> {
  const [base] = await db
    .select({ data: contentVersions.data })
    .from(contentVersions)
    .where(and(eq(contentVersions.siteId, SITE), eq(contentVersions.contentId, 1)));
  if (base === undefined) throw new Error('conteúdo 1 sem versão');
  const article: ContentEdit = {
    ...base.data,
    title: 'Café coado',
    slug: 'cafe-coado',
    blocks: [
      {
        new: true,
        type: 'text',
        content: [{ type: 'paragraph', children: [{ type: 'text', text: 'Use água quente.' }] }],
      },
    ],
  };
  const created = await createForReview(db, GENERATOR_ACTOR, SITE, article);
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  return created.value.id;
}

/** Devolve a versão 1 pedindo a correção automática: o pedido e o job, sem chamar o motor. */
async function returnedWithCorrection(contentId: number) {
  const back = await db.transaction((tx) =>
    returnVersion(tx, revisor, SITE, contentId, 1, COMMENT, { autoCorrect: true }),
  );
  if (!back.ok || back.value.requestId === undefined) throw new Error(JSON.stringify(back));
  return { reviewId: back.value.reviewId, requestId: back.value.requestId };
}

async function requestRows() {
  return db.select().from(correctionRequests).orderBy(asc(correctionRequests.id));
}

async function requestJobs() {
  const result = await db.execute(sql`
    select j.payload, j.max_attempts, j.key
    from graphile_worker._private_jobs j
    join graphile_worker._private_tasks t on t.id = j.task_id
    where t.identifier = ${REQUEST_CORRECTION_TASK}`);
  return result.rows;
}

/** O artigo continua devolvido com o comentário, e nenhuma versão nova foi criada. */
async function expectStillReturned(contentId: number) {
  const rows = await db
    .select({ version: contentVersions.version, status: contentVersions.status })
    .from(contentVersions)
    .where(and(eq(contentVersions.siteId, SITE), eq(contentVersions.contentId, contentId)));
  expect(rows).toEqual([{ version: 1, status: 'rascunho' }]);
  expect(await pendingReturn(db, revisor, SITE, contentId)).toMatchObject({
    ok: true,
    value: { version: 1, comment: COMMENT },
  });
}

describe('pedido de correção ao motor', () => {
  it('pede a produção correction com a versão devolvida, o comentário, o perfil, a instrução e os tipos de bloco, e grava a produção', async () => {
    await db.transaction((tx) =>
      saveSiteProfile(tx, editor, SITE, { ...emptyProfile, editorialStyle: 'Tom leve.' }),
    );
    await db.transaction((tx) =>
      saveExtraInstruction(tx, editor, SITE, 'article', 'Frases curtas.'),
    );
    const id = await generated();
    const { requestId } = await returnedWithCorrection(id);
    const [returned] = await db
      .select({ data: contentVersions.data })
      .from(contentVersions)
      .where(and(eq(contentVersions.siteId, SITE), eq(contentVersions.contentId, id)));
    if (returned === undefined) throw new Error('versão devolvida sumiu');
    const produce = accepting();

    const result = await requestCorrection(db, SYSTEM_ACTOR, requestId, produce);

    expect(result).toEqual({ ok: true, value: { status: 'requested', productionId: 'prod-1' } });
    expect(produce).toHaveBeenCalledTimes(1);
    expect(produce.mock.calls[0]?.[0]).toEqual({
      siteId: SITE,
      pipelineId: 'correction',
      brief: 'Café coado',
      blockTypes: RESOURCES.blockTypes,
      correction: { contentId: id, baseVersion: 1, comment: COMMENT, version: returned.data },
      profile: { editorial_style: 'Tom leve.' },
      extraInstructions: 'Frases curtas.',
    } satisfies ProduceArticleRequest);
    expect(await requestRows()).toMatchObject([
      { id: requestId, productionId: 'prod-1', failure: null },
    ]);
    // Pedir não muda o artigo: a versão corrigida chega depois, pela rota interna.
    await expectStillReturned(id);
  });

  it('a mesma devolução gera um pedido, um job e uma chamada ao motor', async () => {
    const id = await generated();
    const { reviewId, requestId } = await returnedWithCorrection(id);
    const again = await db.transaction((tx) =>
      enqueueCorrectionRequest(tx, {
        siteId: SITE,
        contentId: id,
        baseVersion: 1,
        reviewId,
        createdBy: revisor.email,
      }),
    );
    const produce = accepting();

    const first = await requestCorrection(db, SYSTEM_ACTOR, requestId, produce);
    const second = await requestCorrection(db, SYSTEM_ACTOR, requestId, produce);

    expect(again).toEqual({ requestId });
    expect(await requestRows()).toHaveLength(1);
    expect(await requestJobs()).toEqual([
      {
        payload: { requestId },
        max_attempts: 1,
        key: `${REQUEST_CORRECTION_TASK}:${String(reviewId)}`,
      },
    ]);
    expect(first).toMatchObject({ ok: true, value: { status: 'requested' } });
    expect(second).toEqual({ ok: true, value: { status: 'skipped' } });
    expect(produce).toHaveBeenCalledTimes(1);
  });

  it('dois jobs ao mesmo tempo pedem uma produção só', async () => {
    const id = await generated();
    const { requestId } = await returnedWithCorrection(id);
    const produce = vi.fn<ArticleProducer>(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ ok: true, value: { productionId: 'prod-1' } }), 50),
        ),
    );

    const outcomes = await Promise.all([
      requestCorrection(db, SYSTEM_ACTOR, requestId, produce),
      requestCorrection(db, SYSTEM_ACTOR, requestId, produce),
    ]);

    expect(produce).toHaveBeenCalledTimes(1);
    expect(outcomes.map((o) => o.ok && o.value.status).sort()).toEqual(['requested', 'skipped']);
  });

  it('motor não configurado: grava a falha e o artigo continua devolvido', async () => {
    const id = await generated();
    const { requestId } = await returnedWithCorrection(id);

    const result = await requestCorrection(db, SYSTEM_ACTOR, requestId, null);

    expect(result).toMatchObject({ ok: true, value: { status: 'failed' } });
    expect(await requestRows()).toMatchObject([
      {
        productionId: null,
        failure: expect.stringMatching(/^correction\.generator_not_configured: /) as string,
      },
    ]);
    await expectStillReturned(id);
  });

  it('motor fora do ar: grava a falha, não tenta de novo e o artigo continua devolvido', async () => {
    const id = await generated();
    const { requestId } = await returnedWithCorrection(id);
    const produce = vi.fn<ArticleProducer>(() =>
      Promise.resolve({ ok: false, error: { kind: 'unreachable', message: 'ECONNREFUSED' } }),
    );

    await requestCorrection(db, SYSTEM_ACTOR, requestId, produce);
    const again = await requestCorrection(db, SYSTEM_ACTOR, requestId, produce);

    expect(produce).toHaveBeenCalledTimes(1);
    expect(again).toEqual({ ok: true, value: { status: 'skipped' } });
    expect(await requestRows()).toMatchObject([
      { productionId: null, failure: 'correction.generator_unreachable: ECONNREFUSED' },
    ]);
    await expectStillReturned(id);
  });

  it('não grava execução da rotina antiga', async () => {
    const id = await generated();
    const { requestId } = await returnedWithCorrection(id);

    await requestCorrection(db, SYSTEM_ACTOR, requestId, accepting());

    expect(await db.select().from(generationRuns)).toEqual([]);
  });

  it('pedido inexistente é recusado sem chamar o motor', async () => {
    const produce = accepting();

    expect(await requestCorrection(db, SYSTEM_ACTOR, 999, produce)).toMatchObject({
      ok: false,
      issues: [{ code: 'correction.not_found' }],
    });
    expect(produce).not.toHaveBeenCalled();
  });

  it('pedir a produção exige content.write', async () => {
    const id = await generated();
    const { requestId } = await returnedWithCorrection(id);
    const produce = accepting();

    expect(await requestCorrection(db, revisor, requestId, produce)).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    expect(produce).not.toHaveBeenCalled();
  });
});
