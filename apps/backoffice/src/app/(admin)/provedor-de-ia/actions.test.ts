import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ProviderSettings from '@/domain/generation/provider-settings.ts';

import { saveProviderSettingsAction, testProviderChoiceAction } from './actions.ts';

// As actions só traduzem: sessão e formato do pedido → recusa sem chamar o domínio; desfecho do
// domínio → texto próprio; salvar com sucesso → revalida a tela. Permissão e regra da escolha
// estão no domínio (`provider-settings.test.ts`). O último bloco usa o domínio de verdade, com o
// motor simulado, para conferir que a mensagem do motor não chega ao texto devolvido.

const mocks = vi.hoisted(() => ({
  currentActor: vi.fn(),
  save: vi.fn(),
  test: vi.fn(),
  revalidatePath: vi.fn(),
  env: {},
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/auth/request-actor.ts', () => ({ currentActor: mocks.currentActor }));
vi.mock('@/env.ts', () => ({ getEnv: () => mocks.env }));
vi.mock('@/domain/generation/provider-settings.ts', async (original) => {
  const actual = await original<typeof ProviderSettings>();
  mocks.save.mockImplementation(actual.saveProviderSettings);
  mocks.test.mockImplementation(actual.testProviderChoice);
  return { ...actual, saveProviderSettings: mocks.save, testProviderChoice: mocks.test };
});

const actual = await vi.importActual<typeof ProviderSettings>(
  '@/domain/generation/provider-settings.ts',
);

const admin = { email: 'admin@orakel.local', roles: ['admin'] };
const SONNET = 'anthropic:claude-sonnet-5-5';
const FLUX = 'openrouter:black-forest-labs/flux-3-1-image';
const choice = { provider: 'anthropic', defaultModel: SONNET, recipeModels: { example: SONNET } };
const motor = { baseUrl: 'http://motor.local', token: 'segredo' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentActor.mockResolvedValue({ ok: true, value: admin });
  mocks.env = { GENERATOR_SERVICE_URL: motor.baseUrl, GENERATOR_SERVICE_TOKEN: motor.token };
});

describe('saveProviderSettingsAction', () => {
  it('sem sessão, recusa sem chamar o domínio', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });
    expect(await saveProviderSettingsAction(choice)).toMatchObject({ ok: false });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it.each([
    ['provedor fora da lista', { ...choice, provider: 'fixture' }],
    ['sem modelo padrão', { ...choice, defaultModel: '' }],
    ['modelo que não é texto', { ...choice, recipeModels: { example: 3 } }],
    [
      'provedor de imagem fora da lista',
      { ...choice, image: { provider: 'anthropic', model: 'x' } },
    ],
    ['imagem sem modelo', { ...choice, image: { provider: 'openrouter', model: '' } }],
    ['nada', null],
  ])('entrada fora do formato (%s): recusa sem chamar o domínio', async (_, input) => {
    expect(await saveProviderSettingsAction(input)).toMatchObject({ ok: false });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('salva pelo domínio, com o ator da sessão, e revalida a tela', async () => {
    mocks.save.mockResolvedValue({ status: 'ok', settings: {} });
    expect(await saveProviderSettingsAction({ ...choice, savedBy: 'outro@exemplo.com' })).toEqual({
      ok: true,
      message: 'Configuração do provedor de IA salva.',
    });
    // `savedBy` vindo do navegador é descartado: o domínio usa o e-mail do ator.
    expect(mocks.save).toHaveBeenCalledWith(admin, motor, choice);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/provedor-de-ia');
  });

  it('a escolha de imagem vai ao domínio junto com a de texto, numa chamada só', async () => {
    mocks.save.mockResolvedValue({ status: 'ok', settings: {} });
    const withImage = { ...choice, image: { provider: 'openrouter', model: FLUX } };
    expect(await saveProviderSettingsAction(withImage)).toMatchObject({ ok: true });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith(admin, motor, withImage);
  });

  it.each(['forbidden', 'unavailable', 'refused'])('%s: erro, sem revalidar', async (status) => {
    mocks.save.mockResolvedValue({ status });
    expect(await saveProviderSettingsAction(choice)).toMatchObject({ ok: false });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('motor não configurado: o domínio recebe nulo', async () => {
    mocks.env = {};
    mocks.save.mockResolvedValue({ status: 'unavailable' });
    await saveProviderSettingsAction(choice);
    expect(mocks.save).toHaveBeenCalledWith(admin, null, choice);
  });
});

describe('testProviderChoiceAction', () => {
  const pair = { provider: 'anthropic', model: SONNET };

  it('sem sessão ou com entrada fora do formato, recusa sem chamar o domínio', async () => {
    expect(await testProviderChoiceAction({ provider: 'anthropic' })).toMatchObject({ ok: false });
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });
    expect(await testProviderChoiceAction(pair)).toMatchObject({ ok: false });
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it('sucesso: diz o modelo que respondeu, sem revalidar', async () => {
    mocks.test.mockResolvedValue({ status: 'ok', model: SONNET });
    expect(await testProviderChoiceAction(pair)).toEqual({
      ok: true,
      message: `Teste concluído: ${SONNET} respondeu.`,
    });
    expect(mocks.test).toHaveBeenCalledWith(admin, motor, pair);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'not_available' }, 'O teste falhou: Anthropic está sem chave nesta instalação.'],
    [
      { status: 'rejected', providerStatus: 401 },
      'O teste falhou: Anthropic recusou a chamada (HTTP 401).',
    ],
    [{ status: 'rejected', providerStatus: null }, 'O teste falhou: Anthropic recusou a chamada.'],
    [{ status: 'timeout' }, 'O teste falhou: Anthropic não respondeu no prazo.'],
  ])('falha %o: a razão em texto próprio', async (outcome, message) => {
    mocks.test.mockResolvedValue(outcome);
    expect(await testProviderChoiceAction(pair)).toEqual({ ok: false, message });
  });
});

describe('com o domínio de verdade e o motor simulado', () => {
  const SECRET = 'sk-ant-mensagem-crua-do-provedor';
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    mocks.save.mockImplementation(actual.saveProviderSettings);
    mocks.test.mockImplementation(actual.testProviderChoice);
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    return () => vi.unstubAllGlobals();
  });

  const refusal = (code: string, status: number, extra: object = {}) =>
    Response.json({ error: { code, message: SECRET, ...extra } }, { status });

  it('papel que não é admin: recusado sem chamar o motor', async () => {
    for (const role of ['editor', 'revisor', 'operacao']) {
      mocks.currentActor.mockResolvedValue({ ok: true, value: { email: 'x@y.z', roles: [role] } });
      expect(await saveProviderSettingsAction(choice)).toMatchObject({ ok: false });
      expect(
        await testProviderChoiceAction({ provider: 'anthropic', model: SONNET }),
      ).toMatchObject({ ok: false });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('a mensagem do motor e a do provedor não aparecem no texto devolvido', async () => {
    const responses = [
      () => refusal('bad_request', 400),
      () => refusal('internal', 500),
      () => refusal('provider_rejected', 502, { providerStatus: 401 }),
      () => refusal('provider_not_available', 409),
      () => refusal('provider_timeout', 504),
    ];
    for (const respond of responses) {
      fetchMock.mockImplementation(() => Promise.resolve(respond()));
      const saved = await saveProviderSettingsAction(choice);
      const tested = await testProviderChoiceAction({ provider: 'anthropic', model: SONNET });
      expect(saved.ok).toBe(false);
      expect(tested.ok).toBe(false);
      expect(saved.message).not.toContain(SECRET);
      expect(tested.message).not.toContain(SECRET);
      expect(tested.message).not.toContain('motor respondeu');
    }
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
