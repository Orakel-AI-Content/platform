import { count, eq, sql } from 'drizzle-orm';
import type { ProductionProgress } from '@orakel/generator-contract';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { briefs, pendingChanges } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import {
  activeBriefTopics,
  createBrief,
  createBriefs,
  deleteBrief,
  discardBrief,
  listBriefs,
  reorderBriefs,
  retryBrief,
  updateBrief,
  type BriefBatchInput,
  type BriefInput,
} from '../../src/domain/briefs/briefs.ts';
import { listBriefQueue } from '../../src/domain/briefs/brief-state.ts';
import { dispatchBrief, type ArticleProducer } from '../../src/domain/briefs/dispatch.ts';
import { createContent } from '../../src/domain/content/contents.ts';
import { createAuthor } from '../../src/domain/content/authors.ts';
import { EXPORTED_TABLES } from '../../src/domain/pending-changes/record.ts';
import { createSite } from '../../src/domain/sites/sites.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

let db: Db;
let close: () => Promise<void>;

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };
const nobody: Actor = { email: 'ninguem@exemplo.com', roles: [] };

/** Autor de cada site, criado antes de cada teste. */
const author: Record<string, number> = {};

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  for (const siteId of ['exemplo-a', 'exemplo-b']) {
    const line = (await readFixture(siteId)).find((l) => l.type === 'config');
    if (line?.type !== 'config') throw new Error('fixture sem config');
    await db.transaction((tx) => createSite(tx, SYSTEM_ACTOR, line.data));
    const created = await db.transaction((tx) =>
      createAuthor(tx, editor, siteId, { slug: `autor-${siteId}`, name: `Autor ${siteId}` }),
    );
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    author[siteId] = created.value.id;
  }
  await db.delete(pendingChanges);
  await db.execute(sql`delete from graphile_worker._private_jobs`);
});

const create = (siteId: string, input: BriefInput, actor = editor) =>
  db.transaction((tx) => createBrief(tx, actor, siteId, input));

const createOk = async (topic: string, siteId = 'exemplo-a') => {
  const result = await create(siteId, { topic, authorId: author[siteId] });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value.id;
};

const topics = async (siteId = 'exemplo-a') => {
  const result = await listBriefs(db, editor, siteId);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value.map((brief) => brief.topic);
};

const pending = async () => {
  const [row] = await db.select({ total: count() }).from(pendingChanges);
  return row?.total;
};

describe('fila de pautas', () => {
  it('cria a pauta com tema e autor no fim da fila do site', async () => {
    await createOk('Adubação de orquídeas');
    const result = await create('exemplo-a', {
      topic: '  Poda de roseiras  ',
      authorId: author['exemplo-a'],
    });
    expect(result).toMatchObject({
      ok: true,
      value: {
        topic: 'Poda de roseiras',
        authorId: author['exemplo-a'],
        productionId: null,
        outcome: null,
        contentId: null,
        discardedAt: null,
        createdBy: 'editor@exemplo.com',
      },
    });
    expect(await topics()).toEqual(['Adubação de orquídeas', 'Poda de roseiras']);
    expect(await topics('exemplo-b')).toEqual([]);
  });

  it('não vai para o site: sem mudança pendente e fora das tabelas exportadas', async () => {
    const id = await createOk('Adubação');
    await db.transaction((tx) =>
      updateBrief(tx, editor, 'exemplo-a', id, { topic: 'Rega', authorId: author['exemplo-a'] }),
    );
    await db.transaction((tx) => deleteBrief(tx, editor, 'exemplo-a', id));
    expect(await pending()).toBe(0);
    expect(EXPORTED_TABLES).not.toContain('briefs');
  });

  it('recusa tema vazio, autor de outro site e autor inexistente', async () => {
    // Ids de autor são por site: este só existe no exemplo-b.
    const onlyInB = await db.transaction((tx) =>
      createAuthor(tx, editor, 'exemplo-b', { slug: 'so-no-b', name: 'Só no B' }),
    );
    if (!onlyInB.ok) throw new Error(JSON.stringify(onlyInB.issues));
    expect(await create('exemplo-a', { topic: '  ', authorId: author['exemplo-a'] })).toMatchObject(
      {
        ok: false,
        issues: [{ code: 'brief.topic_required', path: ['topic'] }],
      },
    );
    expect(
      await create('exemplo-a', {
        topic: 'Rega',
        authorId: onlyInB.value.id,
      }),
    ).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.author_not_found', path: ['authorId'] }],
    });
    expect(await create('exemplo-a', { topic: 'Rega', authorId: 999 })).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.author_not_found', path: ['authorId'] }],
    });
    const id = await createOk('Rega');
    expect(
      await db.transaction((tx) =>
        updateBrief(tx, editor, 'exemplo-a', id, { topic: 'Rega', authorId: 999 }),
      ),
    ).toMatchObject({ ok: false, issues: [{ code: 'brief.author_not_found' }] });
    expect(await topics()).toEqual(['Rega']);
  });

  it('recusa site inexistente', async () => {
    expect(await create('sem-site', { topic: 'Rega', authorId: 1 })).toMatchObject({
      ok: false,
      issues: [{ code: 'site.not_found' }],
    });
  });

  it('edita e exclui a pauta que aguarda', async () => {
    const first = await createOk('Rega');
    const second = await createOk('Poda');
    const edited = await db.transaction((tx) =>
      updateBrief(tx, editor, 'exemplo-a', first, {
        topic: 'Rega no inverno',
        authorId: author['exemplo-a'],
      }),
    );
    expect(edited).toMatchObject({ ok: true, value: { id: first, topic: 'Rega no inverno' } });
    expect(await db.transaction((tx) => deleteBrief(tx, editor, 'exemplo-a', second))).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await topics()).toEqual(['Rega no inverno']);
  });

  it('não mexe em pauta de outro site', async () => {
    const id = await createOk('Rega', 'exemplo-b');
    expect(await db.transaction((tx) => deleteBrief(tx, editor, 'exemplo-a', id))).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.not_found' }],
    });
    expect(await topics('exemplo-b')).toEqual(['Rega']);
  });

  it('muda a ordem e a listagem seguinte devolve a nova ordem', async () => {
    const a = await createOk('A');
    const b = await createOk('B');
    const c = await createOk('C');
    expect(await db.transaction((tx) => reorderBriefs(tx, editor, 'exemplo-a', [c, a, b]))).toEqual(
      {
        ok: true,
        value: undefined,
      },
    );
    expect(await topics()).toEqual(['C', 'A', 'B']);
    await createOk('D');
    expect(await topics()).toEqual(['C', 'A', 'B', 'D']);
  });

  it('recusa reordenar com a fila diferente da atual', async () => {
    const a = await createOk('A');
    const b = await createOk('B');
    const other = await createOk('X', 'exemplo-b');
    for (const ids of [[b], [b, a, a], [b, a, other], [b, a, 999]]) {
      expect(
        await db.transaction((tx) => reorderBriefs(tx, editor, 'exemplo-a', ids)),
      ).toMatchObject({
        ok: false,
        issues: [{ code: 'brief.stale_order', path: ['briefIds'] }],
      });
    }
    expect(await topics()).toEqual(['A', 'B']);
  });

  it('recusa editar, excluir ou reordenar pauta em produção ou descartada', async () => {
    const produced = await createOk('Em produção');
    const discarded = await createOk('Descartada');
    const waiting = await createOk('Aguardando');
    await db.update(briefs).set({ productionId: 'producao-1' }).where(eq(briefs.id, produced));
    await db.update(briefs).set({ discardedAt: new Date() }).where(eq(briefs.id, discarded));

    for (const id of [produced, discarded]) {
      expect(
        await db.transaction((tx) =>
          updateBrief(tx, editor, 'exemplo-a', id, {
            topic: 'Outro',
            authorId: author['exemplo-a'],
          }),
        ),
      ).toMatchObject({ ok: false, issues: [{ code: 'brief.not_waiting' }] });
      expect(await db.transaction((tx) => deleteBrief(tx, editor, 'exemplo-a', id))).toMatchObject({
        ok: false,
        issues: [{ code: 'brief.not_waiting' }],
      });
      expect(
        await db.transaction((tx) => reorderBriefs(tx, editor, 'exemplo-a', [waiting, id])),
      ).toMatchObject({ ok: false, issues: [{ code: 'brief.stale_order' }] });
    }
    // Só as que aguardam entram na reordenação; as outras não se movem.
    expect(await db.transaction((tx) => reorderBriefs(tx, editor, 'exemplo-a', [waiting]))).toEqual(
      {
        ok: true,
        value: undefined,
      },
    );
    expect(await topics()).toEqual(['Em produção', 'Descartada', 'Aguardando']);
  });

  it('ator sem content.write não grava; sem site.read não lista', async () => {
    const id = await createOk('Rega');
    expect(
      await create('exemplo-a', { topic: 'Poda', authorId: author['exemplo-a'] }, revisor),
    ).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    expect(await db.transaction((tx) => deleteBrief(tx, revisor, 'exemplo-a', id))).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    expect(await listBriefs(db, nobody, 'exemplo-a')).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    expect(await listBriefs(db, revisor, 'exemplo-a')).toMatchObject({ ok: true });
    expect(await topics()).toEqual(['Rega']);
  });
});

describe('sugestões aprovadas', () => {
  const batch = (siteId: string, input: BriefBatchInput, actor = editor) =>
    db.transaction((tx) => createBriefs(tx, actor, siteId, input));

  it('cria o lote no fim da fila, na ordem recebida e com o mesmo autor', async () => {
    await createOk('Rega');
    const result = await batch('exemplo-a', {
      topics: [' Poda ', 'Adubação'],
      authorId: author['exemplo-a'],
    });
    expect(result).toMatchObject({
      ok: true,
      value: [
        { topic: 'Poda', authorId: author['exemplo-a'], createdBy: 'editor@exemplo.com' },
        { topic: 'Adubação', authorId: author['exemplo-a'] },
      ],
    });
    expect(await topics()).toEqual(['Rega', 'Poda', 'Adubação']);
    expect(await pending()).toBe(0);
  });

  it('recusa o lote inteiro: vazio, tema vazio, autor de outro site', async () => {
    await createOk('Rega');
    // Ids de autor são por site: este só existe no exemplo-b.
    const onlyInB = await db.transaction((tx) =>
      createAuthor(tx, editor, 'exemplo-b', { slug: 'so-no-b', name: 'Só no B' }),
    );
    if (!onlyInB.ok) throw new Error(JSON.stringify(onlyInB.issues));
    expect(await batch('exemplo-a', { topics: [], authorId: author['exemplo-a'] })).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.topics_required' }],
    });
    expect(
      await batch('exemplo-a', { topics: ['Poda', '  '], authorId: author['exemplo-a'] }),
    ).toMatchObject({ ok: false, issues: [{ code: 'brief.topic_required' }] });
    expect(
      await batch('exemplo-a', { topics: ['Poda'], authorId: onlyInB.value.id }),
    ).toMatchObject({ ok: false, issues: [{ code: 'brief.author_not_found' }] });
    expect(
      await batch('exemplo-a', { topics: ['Poda'], authorId: author['exemplo-a'] }, revisor),
    ).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
    expect(await topics()).toEqual(['Rega']);
  });

  it('temas ativos: todas as pautas não descartadas do site, inclusive as já entregues', async () => {
    await createOk('Aguardando');
    const produced = await createOk('Entregue');
    const discarded = await createOk('Descartada');
    await createOk('Do outro site', 'exemplo-b');
    await db
      .update(briefs)
      .set({ productionId: 'producao-1', outcome: 'completed' })
      .where(eq(briefs.id, produced));
    await db.update(briefs).set({ discardedAt: new Date() }).where(eq(briefs.id, discarded));

    expect(await activeBriefTopics(db, editor, 'exemplo-a')).toEqual({
      ok: true,
      value: ['Aguardando', 'Entregue'],
    });
    expect(await activeBriefTopics(db, nobody, 'exemplo-a')).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
  });
});

describe('situação da pauta', () => {
  const produce = async (topic: string, productionId: string) => {
    const id = await createOk(topic);
    await db.update(briefs).set({ productionId }).where(eq(briefs.id, id));
    return id;
  };

  /** Artigo entregue à revisão, para a pauta concluída apontar. */
  const delivered = async () => {
    const created = await db.transaction((tx) =>
      createContent(tx, SYSTEM_ACTOR, 'exemplo-a', {
        kind: 'article',
        slug: 'entregue-pela-producao',
        title: 'Entregue pela produção',
        description: 'Artigo da produção.',
        authorIds: [],
        taxonomyIds: [],
        publishedAt: '2026-12-05T12:00:00-03:00',
        blocks: [
          {
            new: true,
            type: 'text',
            content: [{ type: 'paragraph', children: [{ type: 'text', text: 'Frase.' }] }],
          },
        ],
      }),
    );
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    return created.value.id;
  };

  const base = {
    siteId: 'exemplo-a',

    pipelineId: 'article',

    stages: ['research', 'write'],

    completedStages: [],
  };

  it('grava o desfecho final e a leitura seguinte não pergunta ao motor', async () => {
    const contentId = await delivered();
    const done = await produce('Concluída', 'p-ok');
    const stopped = await produce('Parada', 'p-parou');
    const running = await produce('Em curso', 'p-curso');
    const answers: Record<string, ProductionProgress> = {
      'p-ok': { ...base, productionId: 'p-ok', status: 'completed', currentStage: null, contentId },
      'p-parou': {
        ...base,
        productionId: 'p-parou',
        status: 'stopped',
        currentStage: null,
        contentId: null,
        stopReason: 'attempts_exhausted',
        stoppedAtStage: 'write',
      },
      'p-curso': {
        ...base,
        productionId: 'p-curso',
        status: 'running',
        currentStage: 'write',
        contentId: null,
      },
    };
    const pendingBefore = await pending();
    const read = vi.fn((id: string) =>
      Promise.resolve({ ok: true as const, value: answers[id] as ProductionProgress }),
    );

    const first = await listBriefQueue(db, editor, 'exemplo-a', read);
    expect(first).toMatchObject({
      ok: true,
      value: {
        progressUnavailable: false,
        briefs: [
          { id: done, situation: { state: 'entregue', contentId } },
          { id: stopped, situation: { state: 'parada', stopReason: 'attempts_exhausted' } },
          {
            id: running,
            situation: {
              state: 'em_producao',
              progress: { stages: ['research', 'write'], currentStage: 'write' },
            },
          },
        ],
      },
    });
    expect(read).toHaveBeenCalledTimes(3);

    read.mockClear();
    const second = await listBriefQueue(db, revisor, 'exemplo-a', read);
    expect(second).toMatchObject({
      ok: true,
      value: {
        briefs: [
          { id: done, outcome: 'completed', contentId, situation: { state: 'entregue' } },
          { id: stopped, outcome: 'stopped', stopReason: 'attempts_exhausted' },
          { id: running, outcome: null },
        ],
      },
    });
    expect(read.mock.calls).toEqual([['p-curso']]);
    // Gravar o desfecho não registra mudança pendente: a fila não vai para o site.
    expect(await pending()).toBe(pendingBefore);
  });

  it('o banco exige o motivo na pauta parada e o recusa nas demais', async () => {
    const id = await produce('Parada', 'p-parou');
    await expect(
      db.update(briefs).set({ outcome: 'stopped' }).where(eq(briefs.id, id)),
    ).rejects.toThrow();
    await expect(
      db
        .update(briefs)
        .set({ outcome: 'completed', stopReason: 'stalled' })
        .where(eq(briefs.id, id)),
    ).rejects.toThrow();
    await expect(
      db.update(briefs).set({ outcome: 'stopped', stopReason: 'stalled' }).where(eq(briefs.id, id)),
    ).resolves.toBeDefined();
  });
});

describe('pauta parada', () => {
  /** Pauta cuja produção parou: desfecho e motivo gravados, como a leitura da fila deixa. */
  const stop = async (topic: string, productionId: string) => {
    const id = await createOk(topic);
    await db
      .update(briefs)
      .set({ productionId, outcome: 'stopped', stopReason: 'cost_ceiling' })
      .where(eq(briefs.id, id));
    return id;
  };

  const row = async (id: number) => {
    const [found] = await db
      .select({
        position: briefs.position,
        productionId: briefs.productionId,
        outcome: briefs.outcome,
        stopReason: briefs.stopReason,
        contentId: briefs.contentId,
        discardedAt: briefs.discardedAt,
      })
      .from(briefs)
      .where(eq(briefs.id, id));
    return found;
  };

  const situations = async () => {
    const queue = await listBriefQueue(db, editor, 'exemplo-a', null);
    if (!queue.ok) throw new Error(JSON.stringify(queue.issues));
    return queue.value.briefs.map((brief) => [brief.topic, brief.situation.state]);
  };

  const retry = (id: number, actor = editor, siteId = 'exemplo-a') =>
    db.transaction((tx) => retryBrief(tx, actor, siteId, id));
  const discard = (id: number, actor = editor, siteId = 'exemplo-a') =>
    db.transaction((tx) => discardBrief(tx, actor, siteId, id));

  it('tentar de novo volta a aguardar na mesma posição, sem produção, desfecho nem motivo', async () => {
    await createOk('Antes');
    const id = await stop('Parada', 'p-parou');
    await createOk('Depois');
    const before = await row(id);
    const pendingBefore = await pending();

    expect(await retry(id)).toEqual({ ok: true, value: undefined });

    expect(await row(id)).toEqual({
      position: before?.position,
      productionId: null,
      outcome: null,
      stopReason: null,
      contentId: null,
      discardedAt: null,
    });
    expect(await situations()).toEqual([
      ['Antes', 'aguardando'],
      ['Parada', 'aguardando'],
      ['Depois', 'aguardando'],
    ]);
    // A fila não vai para o site: voltar a aguardar não registra mudança pendente.
    expect(await pending()).toBe(pendingBefore);
  });

  it('a pauta que voltou a aguardar se edita e gera uma produção nova ao produzir agora', async () => {
    const id = await stop('Parada', 'p-parou');
    await retry(id);

    expect(
      await db.transaction((tx) =>
        updateBrief(tx, editor, 'exemplo-a', id, {
          topic: 'Parada, de novo',
          authorId: author['exemplo-a'],
        }),
      ),
    ).toMatchObject({ ok: true });
    const produce = vi.fn<ArticleProducer>(() =>
      Promise.resolve({ ok: true, value: { productionId: 'p-nova' } }),
    );
    expect(
      await db.transaction((tx) =>
        dispatchBrief(tx, editor, 'exemplo-a', id, { produce, pipelineId: 'example' }),
      ),
    ).toMatchObject({ ok: true });
    expect(produce).toHaveBeenCalledTimes(1);
    expect(await row(id)).toMatchObject({ productionId: 'p-nova', outcome: null });
  });

  it('descartar deixa a pauta descartada e listada', async () => {
    const id = await stop('Parada', 'p-parou');
    expect(await discard(id)).toEqual({ ok: true, value: undefined });
    expect((await row(id))?.discardedAt).toBeInstanceOf(Date);
    expect(await situations()).toEqual([['Parada', 'descartada']]);
  });

  it('recusa as duas ações, sem gravar, para pauta que não está parada', async () => {
    const waiting = await createOk('Aguardando');
    const running = await createOk('Em produção');
    await db.update(briefs).set({ productionId: 'p-curso' }).where(eq(briefs.id, running));
    const done = await createOk('Entregue');
    await db
      .update(briefs)
      .set({ productionId: 'p-ok', outcome: 'completed' })
      .where(eq(briefs.id, done));
    const discarded = await stop('Descartada', 'p-descartada');
    await discard(discarded);

    for (const id of [waiting, running, done, discarded]) {
      const before = await row(id);
      for (const action of [retry, discard]) {
        expect(await action(id)).toEqual({
          ok: false,
          issues: [{ code: 'brief.not_stopped', message: 'A pauta não está parada', path: [] }],
        });
      }
      expect(await row(id)).toEqual(before);
    }
  });

  it('recusa pauta de outro site, ator sem content.write e site inexistente', async () => {
    const id = await stop('Parada', 'p-parou');
    const before = await row(id);
    for (const action of [retry, discard]) {
      expect(await action(id, editor, 'exemplo-b')).toMatchObject({
        ok: false,
        issues: [{ code: 'brief.not_found' }],
      });
      expect(await action(id, revisor)).toMatchObject({
        ok: false,
        issues: [{ code: 'forbidden' }],
      });
      expect(await action(id, editor, 'nao-existe')).toMatchObject({
        ok: false,
        issues: [{ code: 'site.not_found' }],
      });
    }
    expect(await row(id)).toEqual(before);
  });
});
