import type { ArticleAssessment, OpinionPoint } from '@orakel/generator-contract';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import {
  contents,
  contentVersions,
  reviewAssessments,
  reviewOpinions,
} from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { GENERATOR_ACTOR, SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import {
  amendInReview,
  createContent,
  listReviewQueue,
  submitForReview,
  updateContent,
  type ContentEdit,
} from '../../src/domain/content/contents.ts';
import { correctForReview, createForReview } from '../../src/domain/content/generated.ts';
import { snapshotLines } from '../../src/domain/export/snapshot.ts';
import { importSnapshot } from '../../src/domain/import/import-snapshot.ts';
import { publishVersion } from '../../src/domain/publications/publish.ts';
import { assessmentFor } from '../../src/domain/reviews/assessments.ts';
import { approveVersion, pendingReturn, returnVersion } from '../../src/domain/reviews/reviews.ts';
import { confirmAndApprove, resetDatabase, setupDatabase } from './helpers.ts';

// Conteúdo do gerador (#539): a rota interna delega a `createForReview` com o
// `GENERATOR_ACTOR`, que cria em revisão e nunca aprova nem publica (RN-GEN-02).

let db: Db;
let close: () => Promise<void>;

const SITE = 'exemplo-a';
const revisor: Actor = { email: 'revisor@orakel.local', roles: ['revisor'] };
const editor: Actor = { email: 'editor@orakel.local', roles: ['editor'] };

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  const imported = await importSnapshot(db, SYSTEM_ACTOR, await readFixture(SITE));
  if (!imported.ok) throw new Error(JSON.stringify(imported.issues));
});

async function versions(contentId: number, siteId = SITE) {
  return db
    .select()
    .from(contentVersions)
    .where(and(eq(contentVersions.siteId, siteId), eq(contentVersions.contentId, contentId)))
    .orderBy(asc(contentVersions.version));
}

/** Artigo novo a partir do conteúdo 1 do fixture, com slug e título próprios. */
async function generatedArticle(siteId = SITE): Promise<ContentEdit> {
  const base = (await versions(1, siteId)).at(-1)?.data;
  if (base === undefined) throw new Error('conteúdo 1 sem versão');
  return {
    ...base,
    title: 'Artigo gerado',
    slug: 'artigo-gerado',
    blocks: [
      {
        new: true,
        type: 'text',
        content: [{ type: 'paragraph', children: [{ type: 'text', text: 'Corpo gerado.' }] }],
      },
    ],
  };
}

async function generate(): Promise<number> {
  const created = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle());
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  return created.value.id;
}

/** Avaliação dentro do `ArticleAssessmentSchema` do contrato do motor. */
const point: OpinionPoint = {
  verdict: 'atende',
  justification: 'Traz comparação própria.',
  excerpts: ['Corpo gerado.'],
};
const assessment: ArticleAssessment = {
  score: 3,
  criteria: {
    estrutura_blocos: 'Um bloco só.',
    tamanho: 'Curto demais.',
    valor_original: 'Pouco valor próprio.',
    trechos_repetidos: 'Nenhum trecho repetido.',
    links_internos: 'Sem links internos.',
  },
  opinion: {
    valor_original: { ...point, verdict: 'nao_atende' },
    politicas_anuncios_afiliados: point,
    linha_editorial: { verdict: 'nao_avaliado' },
  },
  manipulationSignals: [{ description: 'Promoção fora de contexto.', excerpts: ['Corpo gerado.'] }],
};

async function opinionJobs(): Promise<unknown[]> {
  const { rows } = await db.execute<{ payload: unknown }>(
    sql`select j.payload from graphile_worker._private_jobs j
      join graphile_worker._private_tasks t on t.id = j.task_id
      where t.identifier = 'review-opinion'`,
  );
  return rows.map((row) => row.payload);
}

describe('conteúdo do gerador', () => {
  it('cria a versão 1 em revisão e o conteúdo entra na fila de revisão do site', async () => {
    const created = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle());

    expect(created).toMatchObject({ ok: true, value: { version: 1 } });
    if (!created.ok) return;
    const rows = await versions(created.value.id);
    expect(rows.map((row) => [row.version, row.status])).toEqual([[1, 'em_revisao']]);
    const queue = await listReviewQueue(db, revisor, SITE);
    expect(queue.ok && queue.value.map((item) => item.id)).toContain(created.value.id);
  });

  it('enfileira a checagem de links externos da versão 1 na mesma transação (#745)', async () => {
    const id = await generate();

    const { rows } = await db.execute<{ payload: unknown }>(
      sql`select j.payload from graphile_worker._private_jobs j
        join graphile_worker._private_tasks t on t.id = j.task_id
        where t.identifier = 'check-content-links'`,
    );
    expect(rows).toEqual([{ payload: { siteId: SITE, contentId: id, version: 1 } }]);
  });

  it('o ator do gerador recebe forbidden ao aprovar e ao publicar', async () => {
    const id = await generate();

    const approval = await db.transaction((tx) => approveVersion(tx, GENERATOR_ACTOR, SITE, id, 1));
    expect(approval).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });

    // Mesmo com a versão aprovada por uma pessoa, o gerador não publica.
    const approved = await db.transaction((tx) => confirmAndApprove(tx, revisor, SITE, id, 1));
    expect(approved.ok).toBe(true);
    const publication = await db.transaction((tx) =>
      publishVersion(tx, GENERATOR_ACTOR, SITE, id, 1),
    );
    expect(publication).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
    expect((await versions(id)).map((row) => row.status)).toEqual(['aprovado']);
  });

  it('conteúdo inválido devolve as issues e não grava nada', async () => {
    const before = await db.select().from(contentVersions);
    const invalid = { ...(await generatedArticle()), slug: 'Slug Inválido' };

    const result = await createForReview(db, GENERATOR_ACTOR, SITE, invalid);

    expect(result.ok).toBe(false);
    expect(await db.select().from(contentVersions)).toHaveLength(before.length);
  });

  it('site inexistente devolve site.not_found', async () => {
    expect(
      await createForReview(db, GENERATOR_ACTOR, 'nao-existe', await generatedArticle()),
    ).toMatchObject({ ok: false, issues: [{ code: 'site.not_found' }] });
  });
});

describe('chave de entrega do motor', () => {
  const KEY = 'producao-42:entrega';

  async function deliveredContents(siteId = SITE) {
    return db
      .select({ id: contents.id })
      .from(contents)
      .where(and(eq(contents.siteId, siteId), eq(contents.deliveryKey, KEY)));
  }

  it('repetir a chave no site devolve o mesmo conteúdo e a mesma versão, sem criar outro', async () => {
    const first = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
      deliveryKey: KEY,
    });
    expect(first).toMatchObject({ ok: true, value: { version: 1, created: true } });
    if (!first.ok) return;
    const before = await db.select().from(contentVersions);

    const again = await createForReview(
      db,
      GENERATOR_ACTOR,
      SITE,
      { ...(await generatedArticle()), title: 'Outro corpo, mesma entrega' },
      { deliveryKey: KEY },
    );

    expect(again).toEqual({
      ok: true,
      value: { id: first.value.id, version: 1, created: false },
    });
    expect(await db.select().from(contentVersions)).toEqual(before);
    expect(await deliveredContents()).toEqual([{ id: first.value.id }]);
  });

  it('duas entregas simultâneas com a mesma chave criam um conteúdo só', async () => {
    const article = await generatedArticle();
    const [a, b] = await Promise.all([
      createForReview(db, GENERATOR_ACTOR, SITE, article, { deliveryKey: KEY }),
      createForReview(db, GENERATOR_ACTOR, SITE, article, { deliveryKey: KEY }),
    ]);

    expect([a, b]).toMatchObject([{ ok: true }, { ok: true }]);
    if (!a.ok || !b.ok) return;
    expect(a.value.id).toBe(b.value.id);
    expect([a.value.created, b.value.created].sort()).toEqual([false, true]);
    expect(await deliveredContents()).toHaveLength(1);
    expect((await versions(a.value.id)).map((row) => [row.version, row.status])).toEqual([
      [1, 'em_revisao'],
    ]);
  });

  it('a mesma chave em sites diferentes cria conteúdos independentes', async () => {
    const imported = await importSnapshot(db, SYSTEM_ACTOR, await readFixture('exemplo-b'));
    if (!imported.ok) throw new Error(JSON.stringify(imported.issues));

    const a = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
      deliveryKey: KEY,
    });
    const b = await createForReview(
      db,
      GENERATOR_ACTOR,
      'exemplo-b',
      await generatedArticle('exemplo-b'),
      { deliveryKey: KEY },
    );

    expect(a).toMatchObject({ ok: true, value: { created: true } });
    expect(b).toMatchObject({ ok: true, value: { created: true } });
    expect(await deliveredContents()).toHaveLength(1);
    expect(await deliveredContents('exemplo-b')).toHaveLength(1);
  });

  it('sem chave, cada entrega cria um conteúdo, como antes', async () => {
    const first = await generate();
    const article = { ...(await generatedArticle()), slug: 'artigo-gerado-2' };
    const second = await createForReview(db, GENERATOR_ACTOR, SITE, article);

    expect(second).toMatchObject({ ok: true, value: { version: 1, created: true } });
    expect(second.ok && second.value.id).not.toBe(first);
  });

  it('a chave não entra no snapshot de exportação', async () => {
    await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
      deliveryKey: KEY,
    });

    const lines: unknown[] = [];
    await db.transaction(
      async (tx) => {
        for await (const line of snapshotLines(tx, SITE, 'latest')) lines.push(line);
      },
      { isolationLevel: 'repeatable read' },
    );

    expect(JSON.stringify(lines)).toContain('Artigo gerado');
    expect(JSON.stringify(lines)).not.toContain(KEY);
  });
});

describe('avaliação do motor na entrega (workspace#172)', () => {
  const KEY = 'producao-43:entrega';
  it('cria a versão 1 em revisão e grava a avaliação nela', async () => {
    const created = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
      assessment,
    });

    expect(created).toMatchObject({ ok: true, value: { version: 1, created: true } });
    if (!created.ok) return;
    expect((await versions(created.value.id)).map((row) => row.status)).toEqual(['em_revisao']);
    expect(await db.select().from(reviewAssessments)).toMatchObject([
      { siteId: SITE, contentId: created.value.id, version: 1, assessment },
    ]);
  });

  it('com avaliação, o parecer antigo não é pedido; a checagem de links continua', async () => {
    const created = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
      assessment,
    });
    if (!created.ok) throw new Error(JSON.stringify(created.issues));

    expect(await db.select().from(reviewOpinions)).toEqual([]);
    expect(await opinionJobs()).toEqual([]);
    const { rows } = await db.execute(
      sql`select 1 from graphile_worker._private_jobs j
        join graphile_worker._private_tasks t on t.id = j.task_id
        where t.identifier = 'check-content-links'`,
    );
    expect(rows).toHaveLength(1);
  });

  it('sem avaliação, a versão continua recebendo o parecer, e nenhuma avaliação é gravada', async () => {
    const id = await generate();

    expect(await db.select().from(reviewOpinions)).toMatchObject([
      { siteId: SITE, contentId: id, version: 1, status: 'pendente' },
    ]);
    expect(await opinionJobs()).toEqual([{ siteId: SITE, contentId: id, version: 1 }]);
    expect(await db.select().from(reviewAssessments)).toEqual([]);
  });

  it('repetir a chave não cria outro conteúdo nem outra avaliação', async () => {
    const first = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
      deliveryKey: KEY,
      assessment,
    });
    if (!first.ok) throw new Error(JSON.stringify(first.issues));
    const before = await db.select().from(reviewAssessments);

    const again = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
      deliveryKey: KEY,
      assessment: { ...assessment, score: 5 },
    });

    expect(again).toEqual({ ok: true, value: { id: first.value.id, version: 1, created: false } });
    expect(await db.select().from(reviewAssessments)).toEqual(before);
    expect(await db.select().from(contents).where(eq(contents.deliveryKey, KEY))).toHaveLength(1);
  });

  it('conteúdo inválido com avaliação não grava nem o conteúdo nem a avaliação', async () => {
    const before = await db.select().from(contentVersions);
    const invalid = { ...(await generatedArticle()), slug: 'Slug Inválido' };

    const result = await createForReview(db, GENERATOR_ACTOR, SITE, invalid, { assessment });

    expect(result.ok).toBe(false);
    expect(await db.select().from(contentVersions)).toHaveLength(before.length);
    expect(await db.select().from(reviewAssessments)).toEqual([]);
  });

  it('a leitura devolve a avaliação da versão, e ausência quando ela não tem', async () => {
    const created = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
      assessment,
    });
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    const article = { ...(await generatedArticle()), slug: 'artigo-sem-avaliacao' };
    const plain = await createForReview(db, GENERATOR_ACTOR, SITE, article);
    if (!plain.ok) throw new Error(JSON.stringify(plain.issues));
    const without = plain.value.id;

    expect(
      await assessmentFor(db, editor, { siteId: SITE, contentId: created.value.id, version: 1 }),
    ).toEqual({ ok: true, value: { assessment, copiedFromVersion: null } });
    expect(
      await assessmentFor(db, revisor, { siteId: SITE, contentId: without, version: 1 }),
    ).toEqual({ ok: true, value: null });
  });

  it('a leitura exige site.read', async () => {
    const created = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
      assessment,
    });
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    const nobody: Actor = { email: 'ninguem@orakel.local', roles: [] };

    expect(
      await assessmentFor(db, nobody, { siteId: SITE, contentId: created.value.id, version: 1 }),
    ).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
  });

  it('a avaliação não entra no snapshot de exportação', async () => {
    await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), { assessment });

    const lines: unknown[] = [];
    await db.transaction(
      async (tx) => {
        for await (const line of snapshotLines(tx, SITE, 'latest')) lines.push(line);
      },
      { isolationLevel: 'repeatable read' },
    );

    expect(JSON.stringify(lines)).toContain('Artigo gerado');
    expect(JSON.stringify(lines)).not.toContain('Promoção fora de contexto.');
  });
});

describe('versão corrigida pelo gerador (#799)', () => {
  /** Conteúdo do gerador devolvido pelo revisor: a versão 1 volta a `rascunho`, pendente. */
  async function returned(): Promise<number> {
    const id = await generate();
    const back = await db.transaction((tx) =>
      returnVersion(tx, revisor, SITE, id, 1, 'Corrija o corpo.'),
    );
    if (!back.ok) throw new Error(JSON.stringify(back.issues));
    return id;
  }

  /** Os dados da versão 1 com o corpo trocado: a correção que o modelo devolveria. */
  async function corrected(id: number): Promise<ContentEdit> {
    const base = (await versions(id)).at(-1)?.data;
    if (base === undefined) throw new Error(`conteúdo ${id} sem versão`);
    const [block] = base.blocks;
    if (block === undefined) throw new Error('versão sem blocos');
    return {
      ...base,
      blocks: [
        {
          ...block,
          content: [{ type: 'paragraph', children: [{ type: 'text', text: 'Corpo corrigido.' }] }],
        } as ContentEdit['blocks'][number],
      ],
    };
  }

  it('grava a N+1 em revisão pelo gerador, e a devolução deixa de estar pendente', async () => {
    const id = await returned();

    const result = await correctForReview(db, GENERATOR_ACTOR, SITE, id, 1, await corrected(id));

    expect(result).toEqual({ ok: true, value: { id, version: 2 } });
    const rows = await versions(id);
    expect(rows.map((row) => [row.version, row.status, row.createdBy])).toEqual([
      [1, 'rascunho', 'generator'],
      [2, 'em_revisao', 'generator'],
    ]);
    expect(await pendingReturn(db, revisor, SITE, id)).toEqual({ ok: true, value: null });
    const queue = await listReviewQueue(db, revisor, SITE);
    expect(queue.ok && queue.value.map((item) => item.id)).toContain(id);
  });

  it('com avaliação, grava a N+1 com ela e não pede o parecer antigo (workspace#172)', async () => {
    const id = await returned();
    const before = await opinionJobs();

    const result = await correctForReview(
      db,
      GENERATOR_ACTOR,
      SITE,
      id,
      1,
      await corrected(id),
      assessment,
    );

    expect(result).toEqual({ ok: true, value: { id, version: 2 } });
    expect((await versions(id)).at(-1)?.status).toBe('em_revisao');
    expect(await db.select().from(reviewAssessments)).toMatchObject([
      { siteId: SITE, contentId: id, version: 2, assessment, copiedFromVersion: null },
    ]);
    expect(await opinionJobs()).toEqual(before);
    expect(
      await db
        .select()
        .from(reviewOpinions)
        .where(and(eq(reviewOpinions.contentId, id), eq(reviewOpinions.version, 2))),
    ).toEqual([]);
  });

  it('sem avaliação, a N+1 recebe o parecer antigo, como antes', async () => {
    const id = await returned();

    await correctForReview(db, GENERATOR_ACTOR, SITE, id, 1, await corrected(id));

    expect(await opinionJobs()).toContainEqual({ siteId: SITE, contentId: id, version: 2 });
    expect(await db.select().from(reviewAssessments)).toEqual([]);
  });

  it('com avaliação e base desatualizada, nada é gravado, nem a avaliação', async () => {
    const id = await returned();
    const edit = await corrected(id);
    await db.transaction((tx) =>
      updateContent(tx, editor, SITE, id, { ...edit, title: 'Título do editor' }),
    );

    const result = await correctForReview(db, GENERATOR_ACTOR, SITE, id, 1, edit, assessment);

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'content.base_outdated' }] });
    expect(await db.select().from(reviewAssessments)).toEqual([]);
  });

  it('a versão corrigida não sai da fila pelo gerador: aprovar é forbidden', async () => {
    const id = await returned();
    await correctForReview(db, GENERATOR_ACTOR, SITE, id, 1, await corrected(id));

    const approval = await db.transaction((tx) => approveVersion(tx, GENERATOR_ACTOR, SITE, id, 2));

    expect(approval).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
    expect((await versions(id)).at(-1)?.status).toBe('em_revisao');
  });

  it('o editor salvou antes: base desatualizada e a versão do editor fica intacta', async () => {
    const id = await returned();
    const edit = await corrected(id);
    const saved = await db.transaction((tx) =>
      updateContent(tx, editor, SITE, id, { ...edit, title: 'Título do editor' }),
    );
    expect(saved.ok).toBe(true);
    const before = await versions(id);

    const result = await correctForReview(db, GENERATOR_ACTOR, SITE, id, 1, edit);

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'content.base_outdated' }] });
    expect(await versions(id)).toEqual(before);
  });

  it('a base fora de rascunho (reenviada) é base desatualizada e nada é gravado', async () => {
    const id = await returned();
    const resent = await db.transaction((tx) => submitForReview(tx, editor, SITE, id));
    expect(resent.ok).toBe(true);
    const before = await versions(id);

    const result = await correctForReview(db, GENERATOR_ACTOR, SITE, id, 1, await corrected(id));

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'content.base_outdated' }] });
    expect(await versions(id)).toEqual(before);
  });

  it('rascunho sem devolução pendente é base desatualizada e nada é gravado', async () => {
    const draft = await db.transaction(async (tx) =>
      createContent(tx, editor, SITE, await generatedArticle()),
    );
    if (!draft.ok) throw new Error(JSON.stringify(draft.issues));
    const id = draft.value.id;
    const before = await versions(id);

    const result = await correctForReview(db, GENERATOR_ACTOR, SITE, id, 1, await corrected(id));

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'content.base_outdated' }] });
    expect(await versions(id)).toEqual(before);
  });

  it('conteúdo igual ao da base é content.unchanged e a devolução continua pendente', async () => {
    const id = await returned();
    const base = (await versions(id)).at(-1)?.data as ContentEdit;

    const result = await correctForReview(db, GENERATOR_ACTOR, SITE, id, 1, base);

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'content.unchanged' }] });
    expect((await versions(id)).map((row) => [row.version, row.status])).toEqual([[1, 'rascunho']]);
    const pending = await pendingReturn(db, revisor, SITE, id);
    expect(pending.ok && pending.value?.comment).toBe('Corrija o corpo.');
  });

  it('conteúdo inválido para a release devolve as issues e não grava nada', async () => {
    const id = await returned();

    const result = await correctForReview(db, GENERATOR_ACTOR, SITE, id, 1, {
      ...(await corrected(id)),
      slug: 'Slug Inválido',
    });

    expect(result.ok).toBe(false);
    expect(result.ok || result.issues.map((issue) => issue.code)).not.toContain(
      'content.base_outdated',
    );
    expect(await versions(id)).toHaveLength(1);
  });

  it('site ou conteúdo inexistente devolve not_found', async () => {
    const id = await returned();
    const edit = await corrected(id);

    expect(await correctForReview(db, GENERATOR_ACTOR, 'nao-existe', id, 1, edit)).toMatchObject({
      ok: false,
      issues: [{ code: 'site.not_found' }],
    });
    expect(await correctForReview(db, GENERATOR_ACTOR, SITE, 99_999, 1, edit)).toMatchObject({
      ok: false,
      issues: [{ code: 'content.not_found' }],
    });
  });
});

describe('correção à mão na revisão herda a avaliação (workspace#172)', () => {
  /** Corrige à mão a versão em revisão, trocando só o que vier em `change`. */
  async function amend(id: number, version: number, change: Partial<ContentEdit>) {
    const base = (await versions(id)).at(-1)?.data as ContentEdit;
    const amended = await db.transaction((tx) =>
      amendInReview(tx, revisor, SITE, id, version, { ...base, ...change }),
    );
    if (!amended.ok) throw new Error(JSON.stringify(amended.issues));
    return amended.value.version;
  }

  async function assessmentRows(id: number) {
    return db
      .select({
        version: reviewAssessments.version,
        assessment: reviewAssessments.assessment,
        copiedFromVersion: reviewAssessments.copiedFromVersion,
      })
      .from(reviewAssessments)
      .where(eq(reviewAssessments.contentId, id))
      .orderBy(asc(reviewAssessments.version));
  }

  it.each([
    ['muda o texto', { title: 'Título corrigido na revisão' }],
    ['não muda o texto', { publishedAt: '2026-12-01T12:00:00-03:00' }],
  ])(
    'a correção que %s copia a avaliação da N, marcada com a origem, sem parecer',
    async (_, change) => {
      const created = await createForReview(db, GENERATOR_ACTOR, SITE, await generatedArticle(), {
        assessment,
      });
      if (!created.ok) throw new Error(JSON.stringify(created.issues));
      const id = created.value.id;

      const next = await amend(id, 1, change);

      expect(next).toBe(2);
      expect(await assessmentRows(id)).toEqual([
        { version: 1, assessment, copiedFromVersion: null },
        { version: 2, assessment, copiedFromVersion: 1 },
      ]);
      expect(await db.select().from(reviewOpinions)).toEqual([]);
      expect(await opinionJobs()).toEqual([]);
      // A revisão lê a herdada com a origem, para avisar de qual versão ela veio.
      expect(
        await assessmentFor(db, revisor, { siteId: SITE, contentId: id, version: next }),
      ).toEqual({ ok: true, value: { assessment, copiedFromVersion: 1 } });
    },
  );

  it('a versão sem avaliação continua no caminho do parecer, sem avaliação herdada', async () => {
    const id = await generate();

    const next = await amend(id, 1, { title: 'Título corrigido na revisão' });

    expect(await assessmentRows(id)).toEqual([]);
    expect(await opinionJobs()).toContainEqual({ siteId: SITE, contentId: id, version: next });
  });
});
