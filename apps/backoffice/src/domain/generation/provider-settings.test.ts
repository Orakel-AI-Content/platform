import { SITE_PROFILE_RECIPE_ID, type SettingsResponse } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';

import {
  CONFIGURABLE_RECIPE_IDS,
  providerFormOptions,
  readProviderSettings,
  recipeLabel,
  saveProviderSettings,
  testProviderChoice,
} from './provider-settings.ts';

const admin = { email: 'admin@orakel.local', roles: ['admin' as const] };

const settings: SettingsResponse = {
  current: {
    origin: 'saved',
    provider: 'anthropic',
    defaultModel: 'anthropic:claude-sonnet-5-5',
    recipeModels: { 'article-write': 'anthropic:claude-haiku-5-5' },
    image: { origin: 'installation', provider: 'fixture', model: 'fixture' },
    savedBy: 'admin@exemplo.com',
    savedAt: '2026-12-08T12:00:00.000Z',
  },
  providers: [
    {
      id: 'anthropic',
      available: true,
      models: [{ id: 'anthropic:claude-sonnet-5-5', price: null }],
    },
    { id: 'openai', available: false, models: [] },
    { id: 'openrouter', available: false, models: [] },
  ],
  imageProviders: [
    { id: 'openrouter', available: false, models: [] },
    { id: 'google', available: false, models: [] },
  ],
};

const options = (fetch: typeof globalThis.fetch) => ({
  baseUrl: 'http://motor.local',
  token: 't',
  fetch,
});

describe('readProviderSettings', () => {
  it('sem generation.configure: recusa sem chamar o motor', async () => {
    const fetch = vi.fn(() => Promise.resolve(Response.json(settings)));
    for (const role of ['editor', 'revisor', 'operacao'] as const) {
      const actor = { email: 'x@orakel.local', roles: [role] };
      expect(await readProviderSettings(actor, options(fetch))).toEqual({ status: 'forbidden' });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('admin: lê a configuração do motor e a devolve inteira', async () => {
    const urls: string[] = [];
    const fetch = vi.fn((url: URL) => {
      urls.push(url.href);
      return Promise.resolve(Response.json(settings));
    }) as unknown as typeof globalThis.fetch;
    expect(await readProviderSettings(admin, options(fetch))).toEqual({ status: 'ok', settings });
    expect(urls).toEqual(['http://motor.local/v1/settings']);
  });

  it('motor não configurado, fora do ar ou fora do contrato: indisponível', async () => {
    expect(await readProviderSettings(admin, null)).toEqual({ status: 'unavailable' });
    const down = vi.fn(() => Promise.reject(new TypeError('fetch failed')));
    expect(await readProviderSettings(admin, options(down))).toEqual({ status: 'unavailable' });
    const broken = vi.fn(() =>
      Promise.resolve(Response.json({ ...settings, providers: [] })),
    ) as unknown as typeof globalThis.fetch;
    expect(await readProviderSettings(admin, options(broken))).toEqual({ status: 'unavailable' });
  });
});

describe('recipeLabel', () => {
  it('usa o nome do tipo quando a receita tem um; senão, o id', () => {
    expect(recipeLabel(SITE_PROFILE_RECIPE_ID)).toBe('Perfil do site');
    expect(recipeLabel('article-write')).toBe('article-write');
    expect(recipeLabel('example')).toBe('example');
    expect(recipeLabel('constructor')).toBe('constructor');
  });
});

const SONNET = 'anthropic:claude-sonnet-5-5';
const GEMINI = 'openrouter:google/gemini-nano-banana-2.1';
const FLUX = 'openrouter:black-forest-labs/flux-3-1-image';
const GOOGLE = 'google:gemini-nano-banana-2.1';

/** A configuração com o OpenRouter disponível para imagem e o Google sem chave. */
const withImages = (image: SettingsResponse['current']['image']): SettingsResponse => ({
  current: { ...settings.current, origin: 'saved', image } as SettingsResponse['current'],
  providers: settings.providers,
  imageProviders: [
    {
      id: 'openrouter',
      available: true,
      models: [
        { id: GEMINI, price: { usdPerImage: 0.04 } },
        { id: FLUX, price: null },
      ],
    },
    { id: 'google', available: false, models: [{ id: GOOGLE, price: null }] },
  ],
});

/** `fetch` que grava cada pedido e responde com o que o teste der. */
function recorder(respond: () => Response) {
  const calls: { url: string; method: string | undefined; body: unknown }[] = [];
  const fetch = vi.fn((url: URL, init?: RequestInit) => {
    calls.push({
      url: url.href,
      method: init?.method,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    return Promise.resolve(respond());
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const error = (code: string, status: number, extra: object = {}) =>
  Response.json({ error: { code, message: 'sk-segredo do provedor', ...extra } }, { status });

describe('providerFormOptions', () => {
  it('uma linha por receita do contrato, com o rótulo de recipeLabel', () => {
    const { recipes } = providerFormOptions(settings);
    expect(recipes.map((recipe) => recipe.id)).toEqual([...CONFIGURABLE_RECIPE_IDS]);
    expect(recipes).toHaveLength(10);
    expect(recipes[0]).toEqual({ id: 'site-profile', label: 'Perfil do site' });
    expect(recipes.find((recipe) => recipe.id === 'article-write')?.label).toBe('article-write');
  });

  it('valor inicial só do que o motor aceitaria: provedor disponível e modelo do catálogo', () => {
    const { defaults, providers } = providerFormOptions(settings);
    expect(providers.map(({ label, available }) => [label, available])).toEqual([
      ['Anthropic', true],
      ['OpenAI', false],
      ['OpenRouter', false],
    ]);
    expect(defaults.provider).toBe('anthropic');
    expect(defaults.defaultModel).toBe(SONNET);
    // O modelo salvo de `article-write` não está no catálogo: a linha abre sem escolha.
    expect(defaults.recipeModels['article-write']).toBe('');
    expect(Object.keys(defaults.recipeModels)).toHaveLength(10);
  });

  it('instalação em fixture ou provedor sem chave: tudo abre sem escolha', () => {
    const fixture = providerFormOptions({
      ...settings,
      current: {
        origin: 'installation',
        provider: 'fixture',
        defaultModel: 'fixture',
        recipeModels: {},
        image: { origin: 'installation', provider: 'fixture', model: 'fixture' },
      },
    });
    expect(fixture.defaults).toMatchObject({ provider: null, defaultModel: '' });
    const noKey = providerFormOptions({
      ...settings,
      providers: settings.providers.map((provider) => ({ ...provider, available: false })),
    });
    expect(noKey.defaults).toMatchObject({ provider: null, defaultModel: '' });
  });

  it('imagem: os provedores com o nome e a disponibilidade, e a escolha em vigor como valor inicial', () => {
    const { imageProviders, defaults } = providerFormOptions(
      withImages({ origin: 'saved', provider: 'openrouter', model: FLUX }),
    );
    expect(imageProviders.map(({ id, label, available }) => [id, label, available])).toEqual([
      ['openrouter', 'OpenRouter', true],
      ['google', 'Google', false],
    ]);
    expect(imageProviders[0]?.models.map(({ id }) => id)).toEqual([GEMINI, FLUX]);
    expect(defaults.image).toEqual({ provider: 'openrouter', model: FLUX });
  });

  it('imagem em fixture, com o provedor em vigor sem chave ou com modelo fora da lista: abre sem escolha', () => {
    const empty = { provider: null, model: '' };
    expect(providerFormOptions(settings).defaults.image).toEqual(empty);
    for (const image of [
      { origin: 'installation', provider: 'fixture', model: 'fixture' },
      { origin: 'installation', provider: 'google', model: GOOGLE },
      { origin: 'saved', provider: 'google', model: GOOGLE },
      { origin: 'installation', provider: 'openrouter', model: 'openrouter:outro/modelo' },
    ] as const) {
      expect(providerFormOptions(withImages(image)).defaults.image).toEqual(empty);
    }
  });
});

describe('saveProviderSettings', () => {
  const choice = {
    provider: 'anthropic' as const,
    defaultModel: SONNET,
    recipeModels: { 'site-profile': SONNET, 'article-write': '', 'article-seo': undefined },
  };

  it('sem generation.configure: recusa sem chamar o motor', async () => {
    const { fetch, calls } = recorder(() => Response.json(settings));
    for (const role of ['editor', 'revisor', 'operacao'] as const) {
      const actor = { email: 'x@orakel.local', roles: [role] };
      expect(await saveProviderSettings(actor, options(fetch), choice)).toEqual({
        status: 'forbidden',
      });
    }
    expect(calls).toEqual([]);
  });

  it('admin: envia a escolha com o e-mail do ator e sem as receitas deixadas sem modelo', async () => {
    const { fetch, calls } = recorder(() => Response.json(settings));
    expect(await saveProviderSettings(admin, options(fetch), choice)).toEqual({
      status: 'ok',
      settings,
    });
    expect(calls).toEqual([
      {
        url: 'http://motor.local/v1/settings',
        method: 'PUT',
        body: {
          provider: 'anthropic',
          defaultModel: SONNET,
          recipeModels: { 'site-profile': SONNET },
          savedBy: 'admin@orakel.local',
        },
      },
    ]);
  });

  it('com a escolha de imagem: vai no mesmo pedido, como veio', async () => {
    const { fetch, calls } = recorder(() => Response.json(settings));
    const image = { provider: 'openrouter' as const, model: FLUX };
    expect(await saveProviderSettings(admin, options(fetch), { ...choice, image })).toMatchObject({
      status: 'ok',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({
      provider: 'anthropic',
      defaultModel: SONNET,
      recipeModels: { 'site-profile': SONNET },
      image,
      savedBy: 'admin@orakel.local',
    });
  });

  it('escolha de imagem recusada pelo motor: refused; fora do formato: refused sem chamar o motor', async () => {
    const refused = recorder(() => error('bad_request', 400));
    const image = { provider: 'google' as const, model: GOOGLE };
    expect(await saveProviderSettings(admin, options(refused.fetch), { ...choice, image })).toEqual(
      { status: 'refused' },
    );
    const { fetch, calls } = recorder(() => Response.json(settings));
    expect(
      await saveProviderSettings(admin, options(fetch), {
        ...choice,
        image: { provider: 'google', model: '' },
      }),
    ).toEqual({ status: 'refused' });
    expect(calls).toEqual([]);
  });

  it('escolha recusada pelo motor (provedor sem chave, modelo fora do catálogo): refused', async () => {
    const { fetch } = recorder(() => error('bad_request', 400));
    expect(
      await saveProviderSettings(admin, options(fetch), { ...choice, provider: 'openai' }),
    ).toEqual({ status: 'refused' });
  });

  it('escolha fora do formato do contrato: refused, sem chamar o motor', async () => {
    const { fetch, calls } = recorder(() => Response.json(settings));
    expect(
      await saveProviderSettings(admin, options(fetch), { ...choice, defaultModel: '' }),
    ).toEqual({ status: 'refused' });
    expect(calls).toEqual([]);
  });

  it('motor não configurado, fora do ar ou fora do contrato: indisponível', async () => {
    expect(await saveProviderSettings(admin, null, choice)).toEqual({ status: 'unavailable' });
    const down = vi.fn(() => Promise.reject(new TypeError('fetch failed')));
    expect(await saveProviderSettings(admin, options(down), choice)).toEqual({
      status: 'unavailable',
    });
    const { fetch } = recorder(() => Response.json({ nada: true }));
    expect(await saveProviderSettings(admin, options(fetch), choice)).toEqual({
      status: 'unavailable',
    });
  });
});

describe('testProviderChoice', () => {
  const choice = { provider: 'anthropic' as const, model: SONNET };

  it('sem generation.configure: recusa sem chamar o motor', async () => {
    const { fetch, calls } = recorder(() => Response.json({}));
    for (const role of ['editor', 'revisor', 'operacao'] as const) {
      const actor = { email: 'x@orakel.local', roles: [role] };
      expect(await testProviderChoice(actor, options(fetch), choice)).toEqual({
        status: 'forbidden',
      });
    }
    expect(calls).toEqual([]);
  });

  it('admin: testa a escolha dada e devolve o modelo que respondeu', async () => {
    const { fetch, calls } = recorder(() =>
      Response.json({ text: 'ok', model: SONNET, usage: { inputTokens: 9, outputTokens: 1 } }),
    );
    expect(await testProviderChoice(admin, options(fetch), choice)).toEqual({
      status: 'ok',
      model: SONNET,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://motor.local/v1/test-call');
    expect(calls[0]?.body).toMatchObject({ provider: 'anthropic', model: SONNET });
  });

  it('cada razão do provedor e o pedido inválido viram desfechos distintos', async () => {
    const outcome = async (response: () => Response) =>
      testProviderChoice(admin, options(recorder(response).fetch), choice);
    expect(await outcome(() => error('provider_not_available', 409))).toEqual({
      status: 'not_available',
    });
    expect(await outcome(() => error('provider_rejected', 502, { providerStatus: 401 }))).toEqual({
      status: 'rejected',
      providerStatus: 401,
    });
    expect(await outcome(() => error('provider_rejected', 502, { providerStatus: null }))).toEqual({
      status: 'rejected',
      providerStatus: null,
    });
    expect(await outcome(() => error('provider_timeout', 504))).toEqual({ status: 'timeout' });
    expect(await outcome(() => error('bad_request', 400))).toEqual({ status: 'invalid' });
  });

  it('o desfecho nunca leva a mensagem do motor nem a do provedor', async () => {
    for (const response of [
      () => error('provider_rejected', 502, { providerStatus: 401 }),
      () => error('bad_request', 400),
      () => error('internal', 500),
    ]) {
      const result = await testProviderChoice(admin, options(recorder(response).fetch), choice);
      expect(JSON.stringify(result)).not.toContain('sk-segredo');
    }
  });

  it('motor não configurado ou fora do ar: indisponível; escolha vazia: inválida sem chamada', async () => {
    expect(await testProviderChoice(admin, null, choice)).toEqual({ status: 'unavailable' });
    const down = vi.fn(() => Promise.reject(new TypeError('fetch failed')));
    expect(await testProviderChoice(admin, options(down), choice)).toEqual({
      status: 'unavailable',
    });
    const { fetch, calls } = recorder(() => Response.json({}));
    expect(await testProviderChoice(admin, options(fetch), { ...choice, model: '' })).toEqual({
      status: 'invalid',
    });
    expect(calls).toEqual([]);
  });
});
