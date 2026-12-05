import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { pendingChanges } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import {
  EXTRA_INSTRUCTION_KINDS,
  saveExtraInstruction,
  type ExtraInstructionKind,
} from '../../src/domain/generation/extra-instructions.ts';
import { siteGenerationInputs } from '../../src/domain/generation/site-generation-inputs.ts';
import {
  saveSiteProfile,
  SITE_PROFILE_FIELDS,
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

const instruct = async (siteId: string, kind: ExtraInstructionKind, body: string) => {
  const result = await db.transaction((tx) => saveExtraInstruction(tx, editor, siteId, kind, body));
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
};

const profile = async (siteId: string, input: Partial<SiteProfileInput>) => {
  const result = await db.transaction((tx) =>
    saveSiteProfile(tx, editor, siteId, { ...empty, ...input }),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
};

describe('entradas de geração de um site', () => {
  it('devolve o perfil salvo, a instrução do tipo e a origem com o id do site', async () => {
    await profile('exemplo-a', { editorialStyle: 'Tom leve.' });
    await instruct('exemplo-a', 'article', 'Frases curtas.');

    expect(await siteGenerationInputs(db, 'exemplo-a', 'article')).toEqual({
      profile: { editorial_style: 'Tom leve.' },
      extraInstructions: 'Frases curtas.',
      source: { siteId: 'exemplo-a' },
    });
  });

  it('cada site recebe só a sua instrução para o mesmo tipo', async () => {
    await instruct('exemplo-a', 'article', 'Instrução do A.');
    await instruct('exemplo-b', 'article', 'Instrução do B.');

    expect(await siteGenerationInputs(db, 'exemplo-a', 'article')).toMatchObject({
      extraInstructions: 'Instrução do A.',
      source: { siteId: 'exemplo-a' },
    });
    expect(await siteGenerationInputs(db, 'exemplo-b', 'article')).toMatchObject({
      extraInstructions: 'Instrução do B.',
      source: { siteId: 'exemplo-b' },
    });
  });

  it('cada tipo recebe só a sua instrução no mesmo site', async () => {
    await instruct('exemplo-a', 'article', 'Para artigos.');
    await instruct('exemplo-a', 'seo', 'Para SEO.');

    expect(await siteGenerationInputs(db, 'exemplo-a', 'article')).toMatchObject({
      extraInstructions: 'Para artigos.',
    });
    expect(await siteGenerationInputs(db, 'exemplo-a', 'seo')).toMatchObject({
      extraInstructions: 'Para SEO.',
    });
  });

  it('alterar a instrução ou o perfil e chamar de novo devolve o conteúdo novo', async () => {
    await profile('exemplo-a', { seo: 'Palavras antigas.' });
    await instruct('exemplo-a', 'article', 'Antiga.');
    await siteGenerationInputs(db, 'exemplo-a', 'article');

    await profile('exemplo-a', { seo: 'Palavras novas.' });
    await instruct('exemplo-a', 'article', 'Nova.');

    expect(await siteGenerationInputs(db, 'exemplo-a', 'article')).toEqual({
      profile: { seo: 'Palavras novas.' },
      extraInstructions: 'Nova.',
      source: { siteId: 'exemplo-a' },
    });
  });

  it('sem instrução salva para o tipo, a chave fica ausente', async () => {
    await instruct('exemplo-a', 'seo', 'Só SEO.');
    const inputs = await siteGenerationInputs(db, 'exemplo-a', 'article');
    expect('extraInstructions' in inputs).toBe(false);

    await instruct('exemplo-a', 'seo', '');
    expect('extraInstructions' in (await siteGenerationInputs(db, 'exemplo-a', 'seo'))).toBe(false);
  });

  it('sem tipo de instrução extra, só perfil e origem, mesmo com instruções salvas', async () => {
    await profile('exemplo-a', { themeAudience: 'Jardinagem.' });
    for (const kind of EXTRA_INSTRUCTION_KINDS) await instruct('exemplo-a', kind, 'Instrução.');

    expect(await siteGenerationInputs(db, 'exemplo-a')).toEqual({
      profile: { theme_audience: 'Jardinagem.' },
      source: { siteId: 'exemplo-a' },
    });
  });

  it('funciona dentro de uma transação', async () => {
    await instruct('exemplo-a', 'author', 'Bio em terceira pessoa.');
    const inputs = await db.transaction((tx) => siteGenerationInputs(tx, 'exemplo-a', 'author'));
    expect(inputs).toEqual({
      profile: {},
      extraInstructions: 'Bio em terceira pessoa.',
      source: { siteId: 'exemplo-a' },
    });
  });
});
