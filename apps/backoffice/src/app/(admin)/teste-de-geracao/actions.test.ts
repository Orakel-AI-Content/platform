import { EXAMPLE_RECIPE_ID } from '@orakel/generator-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { adjustExampleAction, generateExampleAction } from './actions.ts';

// As ações só delegam ao cliente do motor: sessão → recusa, pedido pelo contrato, falha do
// cliente → motivo do painel, saída pelo schema da receita (#1028).

type GeneratorEnv = { GENERATOR_SERVICE_URL?: string; GENERATOR_SERVICE_TOKEN?: string };

const mocks = vi.hoisted(() => {
  const env: GeneratorEnv = {};
  return { currentActor: vi.fn(), runRecipe: vi.fn(), env };
});

vi.mock('@/auth/request-actor.ts', () => ({ currentActor: mocks.currentActor }));
vi.mock('@/domain/generator/client.ts', () => ({ runRecipe: mocks.runRecipe }));
vi.mock('@/env.ts', () => ({ getEnv: () => mocks.env }));

const editor = { email: 'editor@orakel.local', roles: ['editor'] };
const inputs = {
  profile: { theme_audience: 'Café para iniciantes', editorial_style: 'Didático' },
  extraInstructions: 'Cite o Brasil.',
};
const recipe = { id: EXAMPLE_RECIPE_ID, version: 1 };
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

describe('generateExampleAction', () => {
  it('pede a receita de exemplo com o perfil e a instrução, sem origem', async () => {
    mocks.runRecipe.mockResolvedValue(success({ text: 'Proposta' }));

    const result = await generateExampleAction(inputs);

    expect(mocks.runRecipe).toHaveBeenCalledWith(options, {
      mode: 'generate',
      recipeId: EXAMPLE_RECIPE_ID,
      ...inputs,
    });
    expect(result).toEqual({ ok: true, output: { text: 'Proposta' }, recipe, summary: '' });
  });

  it('instrução extra vazia não vai no pedido', async () => {
    mocks.runRecipe.mockResolvedValue(success({ text: 'Proposta' }));

    await generateExampleAction({ ...inputs, extraInstructions: '' });

    const request = mocks.runRecipe.mock.calls[0]?.[1] as { extraInstructions?: string };
    expect(request.extraInstructions).toBeUndefined();
  });

  it('seção exigida vazia: não gera e devolve quais faltam', async () => {
    mocks.runRecipe.mockResolvedValue({
      ok: false,
      error: { kind: 'missing_sections', message: 'faltam', missingSections: ['editorial_style'] },
    });

    const result = await generateExampleAction({ profile: { theme_audience: 'Café' } });

    expect(result).toEqual({
      ok: false,
      reason: 'missing_sections',
      missingSections: ['editorial_style'],
    });
  });

  it('motor parado: devolve a falha, sem lançar', async () => {
    mocks.runRecipe.mockResolvedValue({
      ok: false,
      error: { kind: 'unreachable', message: 'o motor não respondeu em http://generator:3100' },
    });

    const result = await generateExampleAction(inputs);

    expect(result).toMatchObject({ ok: false, reason: 'failure' });
    expect(result).toHaveProperty('message', expect.stringContaining('não respondeu'));
  });

  it('outro erro do motor vira falha sem o detalhe interno', async () => {
    mocks.runRecipe.mockResolvedValue({
      ok: false,
      error: { kind: 'generator', message: 'o motor respondeu com erro internal (HTTP 500): x' },
    });

    const result = await generateExampleAction(inputs);

    expect(result).toMatchObject({ ok: false, reason: 'failure' });
    expect(JSON.stringify(result)).not.toContain('HTTP 500');
  });

  it('saída fora do formato da receita vira falha', async () => {
    mocks.runRecipe.mockResolvedValue(success({ texto: 'errado' }));

    expect(await generateExampleAction(inputs)).toMatchObject({ ok: false, reason: 'failure' });
  });

  it('sem o motor configurado, devolve a falha sem chamá-lo', async () => {
    mocks.env.GENERATOR_SERVICE_URL = undefined;

    const result = await generateExampleAction(inputs);

    expect(result).toMatchObject({ ok: false, reason: 'failure' });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });

  it('pedido fora do contrato vira falha sem chamar o motor', async () => {
    const result = await generateExampleAction({ profile: { secao_inventada: 'x' } });

    expect(result).toMatchObject({ ok: false, reason: 'failure' });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });

  it('sem sessão, recusa sem chamar o motor', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    const result = await generateExampleAction(inputs);

    expect(result).toEqual({
      ok: false,
      reason: 'failure',
      message: 'Sessão inválida; entre de novo.',
    });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });
});

describe('adjustExampleAction', () => {
  it('ajusta com a proposta atual, o comentário e o resumo anterior', async () => {
    mocks.runRecipe.mockResolvedValue(success({ text: 'Mais curta' }, 'Encurtar.'));
    const request = { currentOutput: { text: 'Proposta' }, comment: 'Encurte', summary: '' };

    const result = await adjustExampleAction(inputs, request);

    expect(mocks.runRecipe).toHaveBeenCalledWith(options, {
      mode: 'adjust',
      recipeId: EXAMPLE_RECIPE_ID,
      ...inputs,
      ...request,
    });
    expect(result).toEqual({
      ok: true,
      output: { text: 'Mais curta' },
      recipe,
      summary: 'Encurtar.',
    });
  });

  it('sem sessão, recusa sem chamar o motor', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    const result = await adjustExampleAction(inputs, {
      currentOutput: { text: 'Proposta' },
      comment: 'Encurte',
      summary: '',
    });

    expect(result).toMatchObject({ ok: false, reason: 'failure' });
    expect(mocks.runRecipe).not.toHaveBeenCalled();
  });
});
