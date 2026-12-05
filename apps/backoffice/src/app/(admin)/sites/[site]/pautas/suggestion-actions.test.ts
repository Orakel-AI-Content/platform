import { BRIEF_SUGGESTIONS_RECIPE_ID } from '@orakel/generator-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { approveBriefSuggestionsAction, suggestBriefsAction } from './suggestion-actions.ts';

// "Sugerir pautas" (workspace#169, R3): o pedido leva perfil (sem instrução extra), quantidade,
// orientação, os temas das pautas não descartadas e o site como origem; do lote saem os temas
// já existentes. Sem sessão, sem content.write ou sem motor, o motor não é chamado. Aprovar
// delega o lote ao domínio, numa transação.

type GeneratorEnv = { GENERATOR_SERVICE_URL?: string; GENERATOR_SERVICE_TOKEN?: string };

const mocks = vi.hoisted(() => {
  const env: GeneratorEnv = {};
  return {
    currentActor: vi.fn(),
    runRecipe: vi.fn(),
    activeBriefTopics: vi.fn(),
    createBriefs: vi.fn(),
    siteGenerationInputs: vi.fn(),
    revalidatePath: vi.fn(),
    env,
  };
});

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/auth/request-actor.ts', () => ({ currentActor: mocks.currentActor }));
vi.mock('@/domain/generator/client.ts', () => ({ runRecipe: mocks.runRecipe }));
vi.mock('@/env.ts', () => ({ getEnv: () => mocks.env }));
vi.mock('@/db/client.ts', () => ({
  getDb: () => ({ db: { transaction: (fn: (tx: unknown) => unknown) => fn('tx') } }),
}));
vi.mock('@/domain/briefs/briefs.ts', () => ({
  activeBriefTopics: mocks.activeBriefTopics,
  createBriefs: mocks.createBriefs,
}));
vi.mock('@/domain/generation/site-generation-inputs.ts', () => ({
  siteGenerationInputs: mocks.siteGenerationInputs,
}));

const editor = { email: 'editor@orakel.local', roles: ['editor'] };
const SITE = 'exemplo-a';
const recipe = { id: BRIEF_SUGGESTIONS_RECIPE_ID, version: 1 };
const profile = { theme_audience: 'Jardinagem.', seo: 'Plantas.' };
const options = { baseUrl: 'http://generator:3100', token: 'token-do-backoffice' };
const success = (topics: string[]) => ({
  ok: true,
  value: { output: { topics }, recipe, model: 'fixture', usage: {}, summary: '' },
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.GENERATOR_SERVICE_URL = 'http://generator:3100';
  mocks.env.GENERATOR_SERVICE_TOKEN = 'token-do-backoffice';
  mocks.currentActor.mockResolvedValue({ ok: true, value: editor });
  mocks.activeBriefTopics.mockResolvedValue({ ok: true, value: ['Poda de roseiras', 'Rega'] });
  mocks.siteGenerationInputs.mockResolvedValue({ profile, source: { siteId: SITE } });
});

describe('suggestBriefsAction', () => {
  it('pede a receita com perfil, quantidade, orientação, temas existentes e o site', async () => {
    mocks.runRecipe.mockResolvedValue(success(['Mudas', 'Adubação']));

    const result = await suggestBriefsAction(SITE, { quantity: 5, request: '  Outono  ' });

    expect(mocks.siteGenerationInputs).toHaveBeenCalledWith(expect.anything(), SITE);
    expect(mocks.activeBriefTopics).toHaveBeenCalledWith(expect.anything(), editor, SITE);
    expect(mocks.runRecipe).toHaveBeenCalledWith(options, {
      mode: 'generate',
      recipeId: BRIEF_SUGGESTIONS_RECIPE_ID,
      profile,
      source: { siteId: SITE },
      quantity: 5,
      existingTopics: ['Poda de roseiras', 'Rega'],
      request: 'Outono',
    });
    expect(result).toEqual({
      ok: true,
      output: { topics: ['Mudas', 'Adubação'] },
      recipe,
      summary: '',
    });
  });

  it('sem orientação nem pautas, o pedido vai sem request e sem existingTopics', async () => {
    mocks.activeBriefTopics.mockResolvedValue({ ok: true, value: [] });
    mocks.runRecipe.mockResolvedValue(success(['Mudas']));

    await suggestBriefsAction(SITE, { quantity: 10, request: '   ' });

    const request = mocks.runRecipe.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(request).not.toHaveProperty('request');
    expect(request).not.toHaveProperty('existingTopics');
    expect(request).toMatchObject({ quantity: 10 });
  });

  it('não oferece sugestão com tema igual ao de uma pauta existente', async () => {
    mocks.runRecipe.mockResolvedValue(success(['  PODA de   roseiras', 'Mudas', 'rega']));

    const result = await suggestBriefsAction(SITE, { quantity: 5, request: '' });

    expect(result).toMatchObject({ ok: true, output: { topics: ['Mudas'] } });
  });

  it.each([undefined, 0, 7, 21, '10'])(
    'quantidade %j recusa sem chamar o motor',
    async (quantity) => {
      expect(await suggestBriefsAction(SITE, { quantity })).toMatchObject({
        ok: false,
        reason: 'failure',
      });
      expect(mocks.runRecipe).not.toHaveBeenCalled();
    },
  );

  it('seção do perfil ausente volta como missing_sections', async () => {
    mocks.runRecipe.mockResolvedValue({
      ok: false,
      error: { kind: 'missing_sections', message: 'faltam', missingSections: ['seo'] },
    });

    expect(await suggestBriefsAction(SITE, { quantity: 10 })).toEqual({
      ok: false,
      reason: 'missing_sections',
      missingSections: ['seo'],
    });
  });

  it('motor parado: devolve a falha, sem expor o endereço nem criar pauta', async () => {
    mocks.runRecipe.mockResolvedValue({
      ok: false,
      error: { kind: 'unreachable', message: 'o motor não respondeu em http://generator:3100' },
    });

    const result = await suggestBriefsAction(SITE, { quantity: 10 });

    expect(result).toEqual({
      ok: false,
      reason: 'failure',
      message: 'O motor de geração não respondeu. Confira se ele está no ar e tente de novo.',
    });
    expect(mocks.createBriefs).not.toHaveBeenCalled();
  });

  it('saída fora do formato da receita vira falha', async () => {
    mocks.runRecipe.mockResolvedValue({
      ok: true,
      value: { output: { temas: [] }, recipe, model: 'fixture', usage: {}, summary: '' },
    });

    expect(await suggestBriefsAction(SITE, { quantity: 10 })).toMatchObject({
      ok: false,
      reason: 'failure',
    });
  });

  it('sem o motor configurado, recusa sem chamá-lo', async () => {
    mocks.env.GENERATOR_SERVICE_URL = undefined;

    expect(await suggestBriefsAction(SITE, { quantity: 10 })).toMatchObject({ ok: false });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });

  it('sem sessão ou sem content.write (revisor), recusa sem chamar o motor', async () => {
    mocks.currentActor.mockResolvedValueOnce({ ok: false, issues: [] });
    expect(await suggestBriefsAction(SITE, { quantity: 10 })).toMatchObject({ ok: false });

    mocks.currentActor.mockResolvedValueOnce({
      ok: true,
      value: { email: 'revisor@orakel.local', roles: ['revisor'] },
    });
    expect(await suggestBriefsAction(SITE, { quantity: 10 })).toEqual({
      ok: false,
      reason: 'failure',
      message: 'Você não tem permissão para cadastrar pautas neste site.',
    });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
    expect(mocks.activeBriefTopics).not.toHaveBeenCalled();
  });
});

describe('approveBriefSuggestionsAction', () => {
  it('cria só os temas marcados, com o autor, e revalida a tela', async () => {
    mocks.createBriefs.mockResolvedValue({ ok: true, value: [{ id: 1 }, { id: 2 }] });

    const result = await approveBriefSuggestionsAction(SITE, {
      topics: ['Mudas', 'Adubação'],
      authorId: 3,
      extra: true,
    });

    expect(mocks.createBriefs).toHaveBeenCalledWith('tx', editor, SITE, {
      topics: ['Mudas', 'Adubação'],
      authorId: 3,
    });
    expect(result).toEqual({ ok: true, message: '2 pautas entraram no fim da fila.' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('recusa do domínio vira a mensagem, sem revalidar', async () => {
    mocks.createBriefs.mockResolvedValue({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para content.write', path: [] }],
    });

    const result = await approveBriefSuggestionsAction(SITE, { topics: ['Mudas'], authorId: 3 });

    expect(result).toEqual({ ok: false, message: 'Sem permissão para content.write' });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('sem sessão, recusa sem chamar o domínio', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    expect(await approveBriefSuggestionsAction(SITE, {})).toEqual({
      ok: false,
      message: 'Sessão inválida; entre de novo.',
    });
    expect(mocks.createBriefs).not.toHaveBeenCalled();
  });
});
