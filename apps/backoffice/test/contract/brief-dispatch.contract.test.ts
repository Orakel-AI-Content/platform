import type { ProduceArticleRequest } from '@orakel/generator-contract';
import { RESOURCES } from '@orakel/content-model/v1';
import { count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { briefs, pendingChanges } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import { addBriefAttachment } from '../../src/domain/briefs/attachments.ts';
import { createBrief, listBriefs } from '../../src/domain/briefs/briefs.ts';
import {
  dispatchBrief,
  type ArticleProducer,
  type DispatchOptions,
} from '../../src/domain/briefs/dispatch.ts';
import { createAuthor } from '../../src/domain/content/authors.ts';
import { saveExtraInstruction } from '../../src/domain/generation/extra-instructions.ts';
import {
  saveSiteProfile,
  SITE_PROFILE_FIELDS,
  type SiteProfileInput,
} from '../../src/domain/generation/site-profile.ts';
import type { GeneratorFailureKind } from '../../src/domain/generator/client.ts';
import { createSite } from '../../src/domain/sites/sites.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

let db: Db;
let close: () => Promise<void>;

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };
const emptyProfile = Object.fromEntries(
  SITE_PROFILE_FIELDS.map((f) => [f, '']),
) as SiteProfileInput;

let authorId: number;

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  const line = (await readFixture('exemplo-a')).find((l) => l.type === 'config');
  if (line?.type !== 'config') throw new Error('fixture sem config');
  await db.transaction((tx) => createSite(tx, SYSTEM_ACTOR, line.data));
  const created = await db.transaction((tx) =>
    createAuthor(tx, editor, 'exemplo-a', { slug: 'autora', name: 'Autora' }),
  );
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  authorId = created.value.id;
  await db.delete(pendingChanges);
  await db.execute(sql`delete from graphile_worker._private_jobs`);
});

const newBrief = async (topic = 'Adubação de orquídeas') => {
  const result = await db.transaction((tx) =>
    createBrief(tx, editor, 'exemplo-a', { topic, authorId }),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value.id;
};

/** Motor que aceita e devolve um id de produção novo a cada pedido. */
const accepting = () => {
  let next = 0;
  return vi.fn<ArticleProducer>(() =>
    Promise.resolve({ ok: true, value: { productionId: `prod-${++next}` } }),
  );
};

const dispatch = (briefId: number, options: Partial<DispatchOptions>, actor = editor) =>
  db.transaction((tx) =>
    dispatchBrief(tx, actor, 'exemplo-a', briefId, {
      produce: accepting(),
      pipelineId: 'example',
      ...options,
    }),
  );

const stored = async (briefId: number) => {
  const [row] = await db
    .select({ productionId: briefs.productionId })
    .from(briefs)
    .where(eq(briefs.id, briefId));
  return row?.productionId;
};

describe('disparo da pauta', () => {
  it('pede ao motor com tema, anexos, autor, tipos de bloco, perfil, instrução de artigo e pipeline, e grava a produção', async () => {
    const briefId = await newBrief();
    for (const [kind, value] of [
      ['note', 'Foque em vasos pequenos.'],
      ['link', 'https://exemplo.com/orquideas'],
    ] as const) {
      const added = await db.transaction((tx) =>
        addBriefAttachment(tx, editor, 'exemplo-a', briefId, { kind, value }),
      );
      if (!added.ok) throw new Error(JSON.stringify(added.issues));
    }
    await db.transaction((tx) =>
      saveSiteProfile(tx, editor, 'exemplo-a', { ...emptyProfile, editorialStyle: 'Tom leve.' }),
    );
    await db.transaction((tx) =>
      saveExtraInstruction(tx, editor, 'exemplo-a', 'article', 'Frases curtas.'),
    );
    await db.transaction((tx) =>
      saveExtraInstruction(tx, editor, 'exemplo-a', 'author', 'Não use.'),
    );
    await db.delete(pendingChanges);
    const produce = accepting();

    const result = await dispatch(briefId, { produce, pipelineId: 'artigo-v2' });

    expect(produce).toHaveBeenCalledTimes(1);
    expect(produce.mock.calls[0]?.[0]).toEqual({
      siteId: 'exemplo-a',
      pipelineId: 'artigo-v2',
      brief: 'Adubação de orquídeas',
      attachments: ['Foque em vasos pequenos.', 'https://exemplo.com/orquideas'],
      authorId,
      blockTypes: RESOURCES.blockTypes,
      profile: { editorial_style: 'Tom leve.' },
      extraInstructions: 'Frases curtas.',
    } satisfies ProduceArticleRequest);
    expect(result).toMatchObject({ ok: true, value: { id: briefId, productionId: 'prod-1' } });
    expect(await stored(briefId)).toBe('prod-1');
    const [pending] = await db.select({ total: count() }).from(pendingChanges);
    expect(pending?.total).toBe(0);
  });

  it('sem anexos nem instrução, as chaves ficam fora do pedido', async () => {
    const briefId = await newBrief();
    const produce = accepting();
    await dispatch(briefId, { produce });
    const request = produce.mock.calls[0]?.[0];
    expect(request).not.toHaveProperty('attachments');
    expect(request).not.toHaveProperty('extraInstructions');
  });

  it('recusa pauta já em produção ou descartada, sem chamar o motor', async () => {
    const produced = await newBrief('Rega');
    await dispatch(produced, {});
    const discarded = await newBrief('Poda');
    await db.update(briefs).set({ discardedAt: new Date() }).where(eq(briefs.id, discarded));

    for (const briefId of [produced, discarded]) {
      const produce = accepting();
      expect(await dispatch(briefId, { produce })).toMatchObject({
        ok: false,
        issues: [{ code: 'brief.not_waiting' }],
      });
      expect(produce).not.toHaveBeenCalled();
    }
    expect(await dispatch(9999, {})).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.not_found' }],
    });
  });

  it.each<GeneratorFailureKind>(['unreachable', 'unauthorized', 'contract', 'generator'])(
    'motor com falha %s: a pauta continua aguardando e o resultado traz o motivo',
    async (kind) => {
      const briefId = await newBrief();
      const produce = vi.fn<ArticleProducer>(() =>
        Promise.resolve({ ok: false, error: { kind, message: `falhou: ${kind}` } }),
      );
      expect(await dispatch(briefId, { produce })).toEqual({
        ok: false,
        issues: [{ code: `brief.generator_${kind}`, message: `falhou: ${kind}`, path: [] }],
      });
      expect(await stored(briefId)).toBeNull();
    },
  );

  it('perfil sem seção exigida: a pauta continua aguardando e a mensagem nomeia a seção', async () => {
    const briefId = await newBrief();
    const produce = vi.fn<ArticleProducer>(() =>
      Promise.resolve({
        ok: false,
        error: {
          kind: 'missing_sections',
          message: 'o perfil não tem as seções exigidas pela receita (422): theme_audience',
          missingSections: ['theme_audience', 'visual_style'],
        },
      }),
    );
    expect(await dispatch(briefId, { produce })).toEqual({
      ok: false,
      issues: [
        {
          code: 'brief.generator_generator',
          message:
            'O perfil do site não tem as seções exigidas para produzir o artigo: theme_audience, visual_style',
          path: [],
        },
      ],
    });
    expect(await stored(briefId)).toBeNull();
    const listed = await listBriefs(db, editor, 'exemplo-a');
    expect(listed.ok && listed.value.map((b) => b.id)).toContain(briefId);
  });

  it('dois disparos simultâneos da mesma pauta chamam o motor uma vez só', async () => {
    const briefId = await newBrief();
    let calls = 0;
    const produce = vi.fn<ArticleProducer>(async () => {
      calls += 1;
      // Segura a trava o bastante para o outro disparo chegar e esperar por ela.
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { ok: true, value: { productionId: `prod-${calls}` } };
    });

    const results = await Promise.all([
      dispatch(briefId, { produce }),
      dispatch(briefId, { produce }),
    ]);

    expect(produce).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({
      issues: [{ code: 'brief.not_waiting' }],
    });
    expect(await stored(briefId)).toBe('prod-1');
  });

  it('ator sem content.write não dispara', async () => {
    const briefId = await newBrief();
    const produce = accepting();
    expect(await dispatch(briefId, { produce }, revisor)).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    expect(produce).not.toHaveBeenCalled();
    const listed = await listBriefs(db, editor, 'exemplo-a');
    expect(listed.ok && listed.value[0]?.productionId).toBeNull();
  });
});
