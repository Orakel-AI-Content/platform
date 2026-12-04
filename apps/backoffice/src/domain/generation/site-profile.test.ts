import { PROFILE_SECTION_MAX_LENGTH, ProfileSchema } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';

import type { Executor } from '../../db/client.ts';
import type { Actor } from '../access/rbac.ts';
import {
  getSiteProfile,
  saveSiteProfile,
  SITE_PROFILE_FIELDS,
  toProfile,
  type SiteProfileInput,
} from './site-profile.ts';

// A permissão e a validação vêm antes de qualquer consulta: o executor recusa ser usado.
const untouchable = new Proxy({} as Executor, {
  get() {
    throw new Error('o domínio não deveria consultar o banco');
  },
});

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };
const nobody: Actor = { email: 'ninguem@exemplo.com', roles: [] };

const empty = Object.fromEntries(SITE_PROFILE_FIELDS.map((f) => [f, ''])) as SiteProfileInput;
const facts = {
  factResponsible: 'Ana Souza',
  factContact: 'ana@exemplo.com',
  factServices: 'Sentry',
};

describe('perfil do site', () => {
  it('recusa gravar sem content.write', async () => {
    await expect(saveSiteProfile(untouchable, revisor, 'exemplo-a', empty)).resolves.toEqual({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para content.write', path: [] }],
    });
  });

  it('recusa ler sem site.read', async () => {
    await expect(getSiteProfile(untouchable, nobody, 'exemplo-a')).resolves.toEqual({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para site.read', path: [] }],
    });
  });

  it('recusa campo acima do teto do contrato antes de consultar o banco', async () => {
    const long = 'x'.repeat(PROFILE_SECTION_MAX_LENGTH + 1);
    await expect(
      saveSiteProfile(untouchable, editor, 'exemplo-a', { ...empty, seo: long }),
    ).resolves.toMatchObject({
      ok: false,
      issues: [{ code: 'site_profile.too_long', path: ['seo'] }],
    });
  });

  it('recusa a ficha de fatos que, com os rótulos, passa do teto', async () => {
    const third = 'x'.repeat(Math.floor(PROFILE_SECTION_MAX_LENGTH / 3));
    await expect(
      saveSiteProfile(untouchable, editor, 'exemplo-a', {
        ...empty,
        factResponsible: third,
        factContact: third,
        factServices: third,
      }),
    ).resolves.toMatchObject({
      ok: false,
      issues: [{ code: 'site_profile.fact_sheet_too_long', path: ['factSheet'] }],
    });
  });
});

describe('perfil no formato do motor', () => {
  it('leva só as seções com conteúdo, aparadas, e nunca a descrição', () => {
    const profile = toProfile({
      ...empty,
      description: 'Blog de jardinagem.',
      themeAudience: '  Iniciantes.  ',
      editorialStyle: 'Tom leve.',
      seo: '   \n ',
    });
    expect(profile).toEqual({ theme_audience: 'Iniciantes.', editorial_style: 'Tom leve.' });
    expect(ProfileSchema.safeParse(profile).success).toBe(true);
  });

  it('mapeia cada coluna para o id da seção do contrato', () => {
    expect(
      toProfile({
        ...empty,
        themeAudience: 'a',
        editorialStyle: 'b',
        seo: 'c',
        monetization: 'd',
        visualStyle: 'e',
      }),
    ).toEqual({
      theme_audience: 'a',
      editorial_style: 'b',
      seo: 'c',
      monetization: 'd',
      visual_style: 'e',
    });
  });

  it('junta a ficha de fatos com rótulo quando os três campos têm conteúdo', () => {
    expect(toProfile({ ...empty, ...facts })).toEqual({
      fact_sheet: 'Responsável: Ana Souza\nContato: ana@exemplo.com\nServiços usados: Sentry',
    });
  });

  it.each(['factResponsible', 'factContact', 'factServices'] as const)(
    'sem %s, a ficha de fatos fica de fora',
    (missing) => {
      expect(toProfile({ ...empty, ...facts, [missing]: '  ' })).toEqual({});
    },
  );
});
