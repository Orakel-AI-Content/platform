import { EXTRA_INSTRUCTIONS_MAX_LENGTH } from '@orakel/generator-contract';
import { count, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { pendingChanges, siteExtraInstructions } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import {
  extraInstructionForGenerator,
  getExtraInstructions,
  saveExtraInstruction,
  saveExtraInstructions,
  type ExtraInstructionKind,
} from '../../src/domain/generation/extra-instructions.ts';
import { createSite } from '../../src/domain/sites/sites.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

let db: Db;
let close: () => Promise<void>;

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };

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
  }
  await db.delete(pendingChanges);
  await db.execute(sql`delete from graphile_worker._private_jobs`);
});

const save = (siteId: string, kind: ExtraInstructionKind, body: string, actor = editor) =>
  db.transaction((tx) => saveExtraInstruction(tx, actor, siteId, kind, body));

const read = async (siteId: string) => {
  const result = await getExtraInstructions(db, editor, siteId);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
};

const rows = async () => {
  const [row] = await db.select({ total: count() }).from(siteExtraInstructions);
  return row?.total;
};

describe('instruções extras', () => {
  it('gravar e ler devolve o texto novo; gravar de novo substitui; vazio é sem instrução', async () => {
    expect(await save('exemplo-a', 'article', '  Frases curtas.  ')).toMatchObject({ ok: true });
    const first = await read('exemplo-a');
    expect(Object.keys(first)).toEqual(['article']);
    expect(first.article).toMatchObject({
      body: 'Frases curtas.',
      updatedBy: 'editor@exemplo.com',
    });
    expect(first.article?.updatedAt).toBeInstanceOf(Date);
    expect(await extraInstructionForGenerator(db, 'exemplo-a', 'article')).toBe('Frases curtas.');

    const outro: Actor = { email: 'outro@exemplo.com', roles: ['editor'] };
    await save('exemplo-a', 'article', 'Frases longas.', outro);
    expect(await read('exemplo-a')).toMatchObject({
      article: { body: 'Frases longas.', updatedBy: 'outro@exemplo.com' },
    });
    expect(await rows()).toBe(1);

    expect(await save('exemplo-a', 'article', '   ')).toMatchObject({ ok: true });
    expect(await read('exemplo-a')).toEqual({});
    expect(await extraInstructionForGenerator(db, 'exemplo-a', 'article')).toBeUndefined();
    expect(await rows()).toBe(0);
  });

  it('cada site e cada tipo leem só a sua instrução', async () => {
    await save('exemplo-a', 'seo', 'Título com a palavra-chave.');
    await save('exemplo-b', 'seo', 'Título sem número.');
    await save('exemplo-a', 'author', 'Bio em terceira pessoa.');

    expect(await read('exemplo-a')).toMatchObject({
      seo: { body: 'Título com a palavra-chave.' },
      author: { body: 'Bio em terceira pessoa.' },
    });
    expect(Object.keys(await read('exemplo-b'))).toEqual(['seo']);
    expect(await extraInstructionForGenerator(db, 'exemplo-b', 'seo')).toBe('Título sem número.');
    expect(await extraInstructionForGenerator(db, 'exemplo-b', 'author')).toBeUndefined();
  });

  it('recusa tipo fora dos cinco e texto acima do teto, sem gravar', async () => {
    expect(await save('exemplo-a', 'pautas' as ExtraInstructionKind, 'x')).toMatchObject({
      ok: false,
      issues: [{ code: 'extra_instruction.unknown_kind', path: ['kind'] }],
    });
    const long = 'x'.repeat(EXTRA_INSTRUCTIONS_MAX_LENGTH + 1);
    expect(await save('exemplo-a', 'seo', long)).toMatchObject({
      ok: false,
      issues: [{ code: 'extra_instruction.too_long', path: ['body'] }],
    });
    expect(await save('exemplo-a', 'seo', 'x'.repeat(EXTRA_INSTRUCTIONS_MAX_LENGTH))).toMatchObject(
      { ok: true },
    );
    expect(await rows()).toBe(1);
  });

  it('recusa ator sem content.write e site inexistente, sem gravar', async () => {
    const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };
    expect(await save('exemplo-a', 'article', 'x', revisor)).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    expect(await save('nao-existe', 'article', 'x')).toMatchObject({
      ok: false,
      issues: [{ code: 'site.not_found' }],
    });
    expect(await rows()).toBe(0);
  });

  it('não registra mudança pendente nem agenda build', async () => {
    await save('exemplo-a', 'policies', 'A');
    await save('exemplo-a', 'policies', 'B');
    await save('exemplo-a', 'policies', '');
    const [pending] = await db.select({ total: count() }).from(pendingChanges);
    const jobs = await db.execute<{ total: number }>(
      sql`select count(*)::int as total from graphile_worker._private_jobs`,
    );
    expect({ pending: pending?.total, jobs: jobs.rows[0]?.total }).toEqual({ pending: 0, jobs: 0 });
  });

  it('salvar os cinco grava os preenchidos, apaga os vazios e só toca no próprio site', async () => {
    await save('exemplo-b', 'article', 'Do outro site.');
    await save('exemplo-a', 'author', 'Bio antiga.');
    const saved = await db.transaction((tx) =>
      saveExtraInstructions(tx, editor, 'exemplo-a', {
        article: ' Frases curtas. ',
        author: '',
        taxonomy: 'Tags no singular.',
        policies: '',
        seo: '',
      }),
    );
    expect(saved).toMatchObject({ ok: true });
    const a = await read('exemplo-a');
    expect(Object.keys(a).sort()).toEqual(['article', 'taxonomy']);
    expect(a.article?.body).toBe('Frases curtas.');
    expect(await read('exemplo-b')).toMatchObject({ article: { body: 'Do outro site.' } });
    expect(Object.keys(await read('exemplo-b'))).toEqual(['article']);
  });

  it('salvar os cinco com um acima do teto não grava nenhum', async () => {
    await save('exemplo-a', 'seo', 'Antes.');
    const result = await db.transaction((tx) =>
      saveExtraInstructions(tx, editor, 'exemplo-a', {
        article: 'Novo.',
        author: 'Nova bio.',
        taxonomy: '',
        policies: 'x'.repeat(EXTRA_INSTRUCTIONS_MAX_LENGTH + 1),
        seo: '',
      }),
    );
    expect(result).toMatchObject({
      ok: false,
      issues: [{ code: 'extra_instruction.too_long', path: ['policies'] }],
    });
    expect(await read('exemplo-a')).toMatchObject({ seo: { body: 'Antes.' } });
    expect(await rows()).toBe(1);
  });
});
