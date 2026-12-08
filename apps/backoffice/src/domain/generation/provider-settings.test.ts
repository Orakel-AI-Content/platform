import { SITE_PROFILE_RECIPE_ID, type SettingsResponse } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';

import { readProviderSettings, recipeLabel } from './provider-settings.ts';

const admin = { email: 'admin@orakel.local', roles: ['admin' as const] };

const settings: SettingsResponse = {
  current: {
    origin: 'saved',
    provider: 'anthropic',
    defaultModel: 'anthropic:claude-sonnet-5-5',
    recipeModels: { 'article-write': 'anthropic:claude-haiku-5-5' },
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
