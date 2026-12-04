import { SITE_PROFILE_RECIPE_ID } from '@orakel/generator-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { adjustSiteProfileAction, generateSiteProfileAction } from './actions.ts';

// "Propor com IA" do perfil (platform#1112): a descrição vai como pedido livre, o perfil vai
// vazio (a ficha de fatos nunca sai), o site ligado vai como origem e a saída passa pelo schema
// da receita do perfil. Sem sessão ou sem content.write, o motor não é chamado.

type GeneratorEnv = { GENERATOR_SERVICE_URL?: string; GENERATOR_SERVICE_TOKEN?: string };

const mocks = vi.hoisted(() => {
  const env: GeneratorEnv = {};
  return { currentActor: vi.fn(), runRecipe: vi.fn(), env };
});

vi.mock('@/auth/request-actor.ts', () => ({ currentActor: mocks.currentActor }));
vi.mock('@/domain/generator/client.ts', () => ({ runRecipe: mocks.runRecipe }));
vi.mock('@/env.ts', () => ({ getEnv: () => mocks.env }));

const editor = { email: 'editor@orakel.local', roles: ['editor'] };
const SITE = 'cafe';
const DESCRIPTION = 'Café especial para quem está começando.';
const recipe = { id: SITE_PROFILE_RECIPE_ID, version: 1 };
const proposal = {
  theme_audience: 'Tema',
  editorial_style: 'Linha',
  seo: 'SEO',
  monetization: 'Monetização',
  visual_style: 'Visual',
};
const success = (output: unknown, summary = '') => ({
  ok: true,
  value: { output, recipe, model: 'fixture', usage: {}, summary },
});
const options = { baseUrl: 'http://generator:3100', token: 'token-do-backoffice' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.GENERATOR_SERVICE_URL = 'http://generator:3100';
  mocks.env.GENERATOR_SERVICE_TOKEN = 'token-do-backoffice';
  mocks.currentActor.mockResolvedValue({ ok: true, value: editor });
});

describe('generateSiteProfileAction', () => {
  it('pede a receita do perfil com a descrição, perfil vazio e o site como origem', async () => {
    mocks.runRecipe.mockResolvedValue(success(proposal));

    const result = await generateSiteProfileAction(SITE, DESCRIPTION);

    expect(mocks.runRecipe).toHaveBeenCalledWith(options, {
      mode: 'generate',
      recipeId: SITE_PROFILE_RECIPE_ID,
      profile: {},
      request: DESCRIPTION,
      source: { siteId: SITE },
    });
    const request = mocks.runRecipe.mock.calls[0]?.[1] as { profile: object };
    expect(request.profile).not.toHaveProperty('fact_sheet');
    expect(result).toEqual({ ok: true, output: proposal, recipe, summary: '' });
  });

  it('saída fora do formato da receita (com ficha de fatos) vira falha', async () => {
    mocks.runRecipe.mockResolvedValue(success({ ...proposal, fact_sheet: 'Responsável: X' }));

    const result = await generateSiteProfileAction(SITE, DESCRIPTION);

    expect(result).toEqual({
      ok: false,
      reason: 'failure',
      message: 'O motor devolveu uma proposta fora do formato da receita. Tente de novo.',
    });
  });

  it('descrição vazia vira falha sem chamar o motor', async () => {
    const result = await generateSiteProfileAction(SITE, '   ');

    expect(result).toMatchObject({ ok: false, reason: 'failure' });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });

  it('motor parado: devolve a falha, sem lançar nem expor o endereço', async () => {
    mocks.runRecipe.mockResolvedValue({
      ok: false,
      error: { kind: 'unreachable', message: 'o motor não respondeu em http://generator:3100' },
    });

    const result = await generateSiteProfileAction(SITE, DESCRIPTION);

    expect(result).toMatchObject({ ok: false, reason: 'failure' });
    expect(JSON.stringify(result)).not.toContain('generator:3100');
  });

  it('sem o motor configurado, devolve a falha sem chamá-lo', async () => {
    mocks.env.GENERATOR_SERVICE_TOKEN = undefined;

    expect(await generateSiteProfileAction(SITE, DESCRIPTION)).toMatchObject({ ok: false });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });

  it('sem sessão, recusa sem chamar o motor', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    expect(await generateSiteProfileAction(SITE, DESCRIPTION)).toEqual({
      ok: false,
      reason: 'failure',
      message: 'Sessão inválida; entre de novo.',
    });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });

  it('sem content.write (revisor), recusa sem chamar o motor', async () => {
    mocks.currentActor.mockResolvedValue({
      ok: true,
      value: { email: 'revisor@orakel.local', roles: ['revisor'] },
    });

    const result = await generateSiteProfileAction(SITE, DESCRIPTION);

    expect(result).toMatchObject({ ok: false, reason: 'failure' });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });
});

describe('adjustSiteProfileAction', () => {
  const adjust = { currentOutput: proposal, comment: 'Mais formal.', summary: 'Resumo' };

  it('ajusta com a proposta atual, o comentário, o resumo e a mesma origem', async () => {
    const adjusted = { ...proposal, editorial_style: 'Linha formal' };
    mocks.runRecipe.mockResolvedValue(success(adjusted, 'Mais formal.'));

    const result = await adjustSiteProfileAction(SITE, DESCRIPTION, adjust);

    expect(mocks.runRecipe).toHaveBeenCalledWith(options, {
      mode: 'adjust',
      recipeId: SITE_PROFILE_RECIPE_ID,
      profile: {},
      request: DESCRIPTION,
      source: { siteId: SITE },
      ...adjust,
    });
    expect(result).toEqual({ ok: true, output: adjusted, recipe, summary: 'Mais formal.' });
  });

  it('sem content.write, recusa sem chamar o motor', async () => {
    mocks.currentActor.mockResolvedValue({
      ok: true,
      value: { email: 'operacao@orakel.local', roles: ['operacao'] },
    });

    const result = await adjustSiteProfileAction(SITE, DESCRIPTION, adjust);

    expect(result).toMatchObject({ ok: false, reason: 'failure' });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });
});
