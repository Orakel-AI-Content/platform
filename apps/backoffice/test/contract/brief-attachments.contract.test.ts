import { ATTACHMENT_MAX_LENGTH, ATTACHMENTS_MAX_COUNT } from '@orakel/generator-contract';
import { count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { briefAttachments, briefs, pendingChanges } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import {
  addBriefAttachment,
  listBriefAttachments,
  removeBriefAttachment,
  type BriefAttachmentInput,
} from '../../src/domain/briefs/attachments.ts';
import { createBrief, deleteBrief } from '../../src/domain/briefs/briefs.ts';
import { createAuthor } from '../../src/domain/content/authors.ts';
import { EXPORTED_TABLES } from '../../src/domain/pending-changes/record.ts';
import { createSite } from '../../src/domain/sites/sites.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

let db: Db;
let close: () => Promise<void>;

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };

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

const createBriefOk = async (topic: string, siteId = 'exemplo-a') => {
  const result = await db.transaction((tx) =>
    createBrief(tx, editor, siteId, { topic, authorId: author[siteId] }),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value.id;
};

const add = (briefId: number, input: BriefAttachmentInput, siteId = 'exemplo-a', actor = editor) =>
  db.transaction((tx) => addBriefAttachment(tx, actor, siteId, briefId, input));

const addOk = async (briefId: number, input: BriefAttachmentInput) => {
  const result = await add(briefId, input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value.id;
};

const remove = (briefId: number, attachmentId: number, siteId = 'exemplo-a') =>
  db.transaction((tx) => removeBriefAttachment(tx, editor, siteId, briefId, attachmentId));

const values = async (briefId: number) => {
  const result = await listBriefAttachments(db, editor, 'exemplo-a', briefId);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value.map((attachment) => [attachment.kind, attachment.value]);
};

const stored = async () => {
  const [row] = await db.select({ total: count() }).from(briefAttachments);
  return row?.total;
};

describe('anexos da pauta', () => {
  it('acrescenta, lista e remove anexos dos três tipos', async () => {
    const briefId = await createBriefOk('Adubação de orquídeas');
    const note = await addOk(briefId, { kind: 'note', value: '  Focar em iniciantes  ' });
    await addOk(briefId, { kind: 'link', value: 'https://exemplo.com/adubacao' });
    await addOk(briefId, { kind: 'reference', value: 'Texto de referência colado.' });

    const listed = await listBriefAttachments(db, editor, 'exemplo-a', briefId);
    expect(listed).toMatchObject({
      ok: true,
      value: [{ id: note, createdBy: 'editor@exemplo.com' }, {}, {}],
    });
    expect(await values(briefId)).toEqual([
      ['note', 'Focar em iniciantes'],
      ['link', 'https://exemplo.com/adubacao'],
      ['reference', 'Texto de referência colado.'],
    ]);

    expect(await remove(briefId, note)).toEqual({ ok: true, value: undefined });
    expect(await values(briefId)).toEqual([
      ['link', 'https://exemplo.com/adubacao'],
      ['reference', 'Texto de referência colado.'],
    ]);
    expect(await remove(briefId, note)).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.attachment_not_found' }],
    });
  });

  it('guarda o nome do arquivo do texto de referência e recusa arquivo de outra extensão', async () => {
    const briefId = await createBriefOk('Adubação');
    await addOk(briefId, { kind: 'reference', value: '# Notas\n\nTexto.', fileName: ' notas.MD ' });
    await addOk(briefId, { kind: 'reference', value: 'Colado.' });
    expect(
      await add(briefId, { kind: 'reference', value: 'PDF', fileName: 'a.pdf' }),
    ).toMatchObject({ ok: false, issues: [{ code: 'brief.attachment_file_type_invalid' }] });
    const listed = await listBriefAttachments(db, editor, 'exemplo-a', briefId);
    expect(listed).toMatchObject({
      ok: true,
      value: [
        { kind: 'reference', value: '# Notas\n\nTexto.', fileName: 'notas.MD' },
        { kind: 'reference', value: 'Colado.', fileName: null },
      ],
    });
    // A restrição do banco segura nome de arquivo em anexo que não é texto de referência.
    await expect(
      db.insert(briefAttachments).values({
        briefId,
        kind: 'note',
        value: 'x',
        fileName: 'x.md',
        createdBy: 'editor@exemplo.com',
      }),
    ).rejects.toThrow();
  });

  it('recusa link que não é URL http(s)', async () => {
    const briefId = await createBriefOk('Rega');
    for (const value of ['exemplo.com/rega', 'ftp://exemplo.com/rega', 'javascript:alert(1)']) {
      expect(await add(briefId, { kind: 'link', value })).toMatchObject({
        ok: false,
        issues: [{ code: 'brief.attachment_link_invalid' }],
      });
    }
    await addOk(briefId, { kind: 'link', value: 'http://exemplo.com/rega' });
    expect(await stored()).toBe(1);
  });

  it('recusa passar dos tetos do contrato com o motor', async () => {
    const briefId = await createBriefOk('Poda');
    expect(
      await add(briefId, { kind: 'reference', value: 'a'.repeat(ATTACHMENT_MAX_LENGTH + 1) }),
    ).toMatchObject({ ok: false, issues: [{ code: 'brief.attachment_too_long' }] });
    await addOk(briefId, { kind: 'reference', value: 'a'.repeat(ATTACHMENT_MAX_LENGTH) });
    for (let i = 1; i < ATTACHMENTS_MAX_COUNT; i += 1) {
      await addOk(briefId, { kind: 'note', value: `Anotação ${i}` });
    }
    expect(await add(briefId, { kind: 'note', value: 'Uma a mais' })).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.attachments_limit' }],
    });
    expect(await stored()).toBe(ATTACHMENTS_MAX_COUNT);
  });

  it('recusa acrescentar ou remover anexo de pauta em produção ou descartada', async () => {
    const produced = await createBriefOk('Em produção');
    const discarded = await createBriefOk('Descartada');
    const kept: Record<number, number> = {};
    for (const id of [produced, discarded]) {
      kept[id] = await addOk(id, { kind: 'note', value: 'Antes do disparo' });
    }
    await db.update(briefs).set({ productionId: 'producao-1' }).where(eq(briefs.id, produced));
    await db.update(briefs).set({ discardedAt: new Date() }).where(eq(briefs.id, discarded));

    for (const id of [produced, discarded]) {
      expect(await add(id, { kind: 'note', value: 'Depois' })).toMatchObject({
        ok: false,
        issues: [{ code: 'brief.not_waiting' }],
      });
      expect(await remove(id, kept[id] ?? 0)).toMatchObject({
        ok: false,
        issues: [{ code: 'brief.not_waiting' }],
      });
      // Listar continua valendo: o disparo lê os anexos da pauta em produção.
      expect(await values(id)).toEqual([['note', 'Antes do disparo']]);
    }
  });

  it('excluir a pauta remove os anexos dela', async () => {
    const gone = await createBriefOk('Some');
    const stays = await createBriefOk('Fica');
    await addOk(gone, { kind: 'note', value: 'Vai junto' });
    await addOk(gone, { kind: 'link', value: 'https://exemplo.com' });
    await addOk(stays, { kind: 'note', value: 'Continua' });

    expect(await db.transaction((tx) => deleteBrief(tx, editor, 'exemplo-a', gone))).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await stored()).toBe(1);
    expect(await values(stays)).toEqual([['note', 'Continua']]);
  });

  it('não mexe em anexo de pauta de outro site', async () => {
    const briefId = await createBriefOk('Rega', 'exemplo-b');
    expect(await add(briefId, { kind: 'note', value: 'Intrusa' })).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.not_found' }],
    });
    expect(await listBriefAttachments(db, editor, 'exemplo-a', briefId)).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.not_found' }],
    });
    const own = await db.transaction((tx) =>
      addBriefAttachment(tx, editor, 'exemplo-b', briefId, { kind: 'note', value: 'Dona' }),
    );
    if (!own.ok) throw new Error(JSON.stringify(own.issues));
    expect(await remove(briefId, own.value.id)).toMatchObject({
      ok: false,
      issues: [{ code: 'brief.not_found' }],
    });
    // Anexo de outra pauta do mesmo site também não é removido por esta.
    const other = await createBriefOk('Poda', 'exemplo-b');
    expect(
      await db.transaction((tx) =>
        removeBriefAttachment(tx, editor, 'exemplo-b', other, own.value.id),
      ),
    ).toMatchObject({ ok: false, issues: [{ code: 'brief.attachment_not_found' }] });
    expect(await stored()).toBe(1);
  });

  it('não vai para o site e respeita as permissões', async () => {
    const briefId = await createBriefOk('Rega');
    const id = await addOk(briefId, { kind: 'note', value: 'Anotação' });
    expect(
      await add(briefId, { kind: 'note', value: 'Revisor' }, 'exemplo-a', revisor),
    ).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
    expect(await listBriefAttachments(db, revisor, 'exemplo-a', briefId)).toMatchObject({
      ok: true,
    });
    expect(await remove(briefId, id)).toEqual({ ok: true, value: undefined });
    const [pending] = await db.select({ total: count() }).from(pendingChanges);
    expect(pending?.total).toBe(0);
    expect(EXPORTED_TABLES).not.toContain('brief_attachments');
  });
});
