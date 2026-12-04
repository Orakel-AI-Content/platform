import { readFile } from 'node:fs/promises';

import { ProfileSchema } from '@orakel/generator-contract';
import { asc, count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { editorialContexts, pendingChanges, siteProfiles } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import { createEditorialContext } from '../../src/domain/generation/editorial-contexts.ts';
import {
  getSiteProfile,
  saveSiteProfile,
  SITE_PROFILE_FIELDS,
  siteProfileForGenerator,
  type SiteProfileInput,
} from '../../src/domain/generation/site-profile.ts';
import { createSite } from '../../src/domain/sites/sites.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

let db: Db;
let close: () => Promise<void>;

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const empty = Object.fromEntries(SITE_PROFILE_FIELDS.map((f) => [f, ''])) as SiteProfileInput;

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

const save = (siteId: string, input: Partial<SiteProfileInput>, actor: Actor = editor) =>
  db.transaction((tx) => saveSiteProfile(tx, actor, siteId, { ...empty, ...input }));

const totals = async () => {
  const [pending] = await db.select({ total: count() }).from(pendingChanges);
  const jobs = await db.execute<{ total: number }>(
    sql`select count(*)::int as total from graphile_worker._private_jobs`,
  );
  return { pending: pending?.total, jobs: jobs.rows[0]?.total };
};

describe('perfil do site', () => {
  it('gravar e ler em seguida devolve o conteúdo novo, também no formato do motor', async () => {
    expect(await save('exemplo-a', { editorialStyle: 'Tom leve.' })).toMatchObject({ ok: true });
    expect(await siteProfileForGenerator(db, 'exemplo-a')).toEqual({
      editorial_style: 'Tom leve.',
    });

    expect(
      await save('exemplo-a', {
        description: '  Blog de jardinagem.  ',
        editorialStyle: 'Tom sério.',
        seo: 'Palavras longas.',
        factResponsible: 'Ana Souza',
        factContact: 'ana@exemplo.com',
        factServices: 'Sentry',
      }),
    ).toMatchObject({ ok: true });

    const read = await getSiteProfile(db, editor, 'exemplo-a');
    if (!read.ok) throw new Error(JSON.stringify(read.issues));
    expect(read.value).toMatchObject({
      description: 'Blog de jardinagem.',
      editorialStyle: 'Tom sério.',
      seo: 'Palavras longas.',
      themeAudience: '',
      updatedBy: 'editor@exemplo.com',
    });
    expect(read.value?.updatedAt).toBeInstanceOf(Date);

    const profile = await siteProfileForGenerator(db, 'exemplo-a');
    expect(profile).toEqual({
      editorial_style: 'Tom sério.',
      seo: 'Palavras longas.',
      fact_sheet: 'Responsável: Ana Souza\nContato: ana@exemplo.com\nServiços usados: Sentry',
    });
    expect(ProfileSchema.safeParse(profile).success).toBe(true);
  });

  it('campo ausente (o formulário manda o vazio assim) grava texto vazio', async () => {
    await save('exemplo-a', { editorialStyle: 'Tom leve.', seo: 'Palavras.' });

    const partial = { seo: 'Outras.' } as unknown as SiteProfileInput;
    expect(
      await db.transaction((tx) => saveSiteProfile(tx, editor, 'exemplo-a', partial)),
    ).toMatchObject({ ok: true });

    const read = await getSiteProfile(db, editor, 'exemplo-a');
    expect(read).toMatchObject({ ok: true, value: { editorialStyle: '', seo: 'Outras.' } });
  });

  it('cada site tem o seu perfil; site sem perfil lê undefined e vai ao motor vazio', async () => {
    await save('exemplo-a', { seo: 'A' });
    expect(await getSiteProfile(db, editor, 'exemplo-b')).toEqual({ ok: true, value: undefined });
    expect(await siteProfileForGenerator(db, 'exemplo-b')).toEqual({});
  });

  it('não registra mudança pendente nem agenda build', async () => {
    await save('exemplo-a', { seo: 'A' });
    await save('exemplo-a', { seo: 'B' });
    expect(await totals()).toEqual({ pending: 0, jobs: 0 });
  });

  it('recusa site inexistente e ator sem content.write, sem gravar', async () => {
    expect(await save('nao-existe', { seo: 'A' })).toMatchObject({
      ok: false,
      issues: [{ code: 'site.not_found' }],
    });
    const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };
    expect(await save('exemplo-a', { seo: 'A' }, revisor)).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    const [row] = await db.select({ total: count() }).from(siteProfiles);
    expect(row?.total).toBe(0);
  });
});

describe('cópia do contexto editorial na migração', () => {
  const backfill = async () => {
    const migration = await readFile(
      new URL('../../drizzle/0042_perfil_do_site.sql', import.meta.url),
      'utf8',
    );
    await db.execute(sql.raw(migration.split('--> statement-breakpoint').at(-1) ?? ''));
  };
  const contexts = () =>
    db
      .select()
      .from(editorialContexts)
      .orderBy(asc(editorialContexts.siteId), asc(editorialContexts.version));

  it('copia a versão de maior número, idêntica, e deixa sem perfil o site sem contexto', async () => {
    const write = (body: string, email: string) =>
      db.transaction((tx) =>
        createEditorialContext(tx, { email, roles: ['editor'] }, 'exemplo-a', body),
      );
    await write('Tom leve.', 'primeira@exemplo.com');
    await write('Tom sério.\n\nCom parágrafos.', 'segunda@exemplo.com');
    const before = await contexts();

    await backfill();

    const rows = await db.select().from(siteProfiles);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      siteId: 'exemplo-a',
      editorialStyle: 'Tom sério.\n\nCom parágrafos.',
      updatedBy: 'segunda@exemplo.com',
      updatedAt: before[1]?.createdAt,
      description: '',
      themeAudience: '',
      factResponsible: '',
    });
    expect(await contexts()).toEqual(before);
  });

  it('rodar de novo não duplica nem sobrescreve o perfil já existente', async () => {
    await db.transaction((tx) => createEditorialContext(tx, editor, 'exemplo-a', 'Tom leve.'));
    await backfill();
    await save('exemplo-a', { editorialStyle: 'Editado depois.' });

    await backfill();

    const rows = await db
      .select({ editorialStyle: siteProfiles.editorialStyle })
      .from(siteProfiles)
      .where(eq(siteProfiles.siteId, 'exemplo-a'));
    expect(rows).toEqual([{ editorialStyle: 'Editado depois.' }]);
  });
});
