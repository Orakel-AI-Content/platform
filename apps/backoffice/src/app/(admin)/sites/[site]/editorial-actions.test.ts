import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createAuthorAction,
  createEditorialContextAction,
  createMenuAction,
  createTaxonomyAction,
  saveExtraInstructionsAction,
  saveSiteProfileAction,
  updateAuthorAction,
  updateInstitutionalTextsAction,
  updateMenuAction,
  updateTaxonomyAction,
} from './editorial-actions.ts';

// As actions só traduzem: sessão → recusa, Result do domínio → issues com path, sucesso →
// revalida a lista. Regras e permissão estão nos testes de contrato do domínio.

const mocks = vi.hoisted(() => ({
  currentActor: vi.fn(),
  revalidatePath: vi.fn(),
  write: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/auth/request-actor.ts', () => ({ currentActor: mocks.currentActor }));
vi.mock('@/db/client.ts', () => ({
  getDb: () => ({ db: { transaction: (fn: (tx: unknown) => unknown) => fn({}) } }),
}));
vi.mock('@/domain/content/authors.ts', () => ({
  createAuthor: mocks.write,
  updateAuthor: mocks.write,
}));
vi.mock('@/domain/content/taxonomies.ts', () => ({
  createTaxonomy: mocks.write,
  updateTaxonomy: mocks.write,
}));
vi.mock('@/domain/content/menus.ts', () => ({ createMenu: mocks.write, updateMenu: mocks.write }));
vi.mock('@/domain/sites/sites.ts', () => ({ updateInstitutionalTexts: mocks.write }));
vi.mock('@/domain/generation/editorial-contexts.ts', () => ({
  createEditorialContext: mocks.write,
}));
vi.mock('@/domain/generation/site-profile.ts', () => ({ saveSiteProfile: mocks.write }));
vi.mock('@/domain/generation/extra-instructions.ts', () => ({
  saveExtraInstructions: mocks.write,
}));

const editor = { email: 'editor@orakel.local', roles: ['editor'] };

const actions = [
  ['autor (criar)', () => createAuthorAction('exemplo-a', {}), '/sites/exemplo-a/autores'],
  ['autor (editar)', () => updateAuthorAction('exemplo-a', 1, {}), '/sites/exemplo-a/autores'],
  ['taxonomia (criar)', () => createTaxonomyAction('exemplo-a', {}), '/sites/exemplo-a/taxonomias'],
  [
    'taxonomia (editar)',
    () => updateTaxonomyAction('exemplo-a', 1, {}),
    '/sites/exemplo-a/taxonomias',
  ],
  ['menu (criar)', () => createMenuAction('exemplo-a', {}), '/sites/exemplo-a/menus'],
  ['menu (editar)', () => updateMenuAction('exemplo-a', 1, {}), '/sites/exemplo-a/menus'],
  [
    'institucionais',
    () => updateInstitutionalTextsAction('exemplo-a', {}),
    '/sites/exemplo-a/institucionais',
  ],
  [
    'contexto editorial',
    () => createEditorialContextAction('exemplo-a', { body: 'Tom leve.' }),
    '/sites/exemplo-a/contextos',
  ],
  ['perfil do site', () => saveSiteProfileAction('exemplo-a', {}), '/sites/exemplo-a/perfil'],
  [
    'instruções extras',
    () => saveExtraInstructionsAction('exemplo-a', {}),
    '/sites/exemplo-a/instrucoes',
  ],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentActor.mockResolvedValue({ ok: true, value: editor });
});

describe('ações das entidades editoriais', () => {
  it.each(actions)('%s: sem sessão não chama o domínio', async (_, action) => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    expect(await action()).toMatchObject({ ok: false, issues: [] });
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each(actions)('%s: recusa do domínio volta com path e não revalida', async (_, action) => {
    mocks.write.mockResolvedValue({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para content.write', path: [] }],
    });

    expect(await action()).toEqual({
      ok: false,
      message: 'Não foi possível salvar.',
      issues: [{ path: [], message: 'Sem permissão para content.write' }],
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each(actions)('%s: sucesso revalida a lista', async (_, action, path) => {
    mocks.write.mockResolvedValue({ ok: true, value: undefined });

    expect(await action()).toMatchObject({ ok: true });
    expect(mocks.write.mock.calls[0]?.slice(0, 3)).toEqual([{}, editor, 'exemplo-a']);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(path);
  });

  it('institucionais: o path volta sem o prefixo da configuração', async () => {
    mocks.write.mockResolvedValue({
      ok: false,
      issues: [
        { code: 'schema.custom', message: 'Inválido', path: ['institutionalTexts', 'about'] },
      ],
    });

    expect(await updateInstitutionalTextsAction('exemplo-a', {})).toMatchObject({
      issues: [{ path: ['about'], message: 'Inválido' }],
    });
  });

  it('contexto editorial: o texto vai ao domínio; sem texto, vazio', async () => {
    mocks.write.mockResolvedValue({ ok: true, value: { version: 2 } });

    await createEditorialContextAction('exemplo-a', { body: 'Tom leve.' });
    await createEditorialContextAction('exemplo-a', {});

    expect(mocks.write.mock.calls.map((call: unknown[]) => call[3])).toEqual(['Tom leve.', '']);
  });

  it('perfil do site: os campos vão ao domínio como chegaram', async () => {
    mocks.write.mockResolvedValue({ ok: true, value: { updatedAt: new Date() } });

    await saveSiteProfileAction('exemplo-a', { seo: 'palavras' });

    expect(mocks.write.mock.calls[0]?.[3]).toEqual({ seo: 'palavras' });
  });

  it('instruções extras: os cinco vão ao domínio; o teto volta no campo do tipo', async () => {
    mocks.write.mockResolvedValue({
      ok: false,
      issues: [{ code: 'extra_instruction.too_long', message: 'Use até 4000', path: ['seo'] }],
    });

    const value = { article: 'Frases curtas.', seo: 'x' };
    expect(await saveExtraInstructionsAction('exemplo-a', value)).toMatchObject({
      issues: [{ path: ['seo'], message: 'Use até 4000' }],
    });
    expect(mocks.write.mock.calls[0]?.[3]).toEqual(value);
  });

  it('slug repetido volta no campo slug', async () => {
    mocks.write.mockResolvedValue({
      ok: false,
      issues: [{ code: 'author.slug_exists', message: 'Já existe', path: ['slug'] }],
    });

    expect(await createAuthorAction('exemplo-a', {})).toMatchObject({
      issues: [{ path: ['slug'], message: 'Já existe' }],
    });
  });
});
