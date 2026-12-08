import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProviderSettingsForm } from '@/components/generation/ProviderSettingsForm';
import { ProviderSettingsView } from '@/components/generation/ProviderSettingsView';
import { ForbiddenScreen } from '@/components/shared/ForbiddenScreen';
import Alert from '@/components/ui/Alert';

// Tela do provedor de IA (workspace#200): só o admin a abre, e o motor só é chamado depois da
// permissão. Motor fora do ar ou não configurado mostra o aviso no lugar da configuração.

const mocks = vi.hoisted(() => ({
  currentActor: vi.fn(),
  env: {},
}));
vi.mock('@/auth/request-actor.ts', () => ({ currentActor: mocks.currentActor }));
vi.mock('@/env.ts', () => ({ getEnv: () => mocks.env }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { default: ProviderSettingsPage } = await import('./page.tsx');

const settings = {
  current: {
    origin: 'installation',
    provider: 'anthropic',
    defaultModel: 'anthropic:claude-sonnet-5-5',
    recipeModels: {},
    image: { origin: 'installation', provider: 'fixture', model: 'fixture' },
  },
  providers: [
    { id: 'anthropic', available: true, models: [] },
    { id: 'openai', available: false, models: [] },
    { id: 'openrouter', available: false, models: [] },
  ],
  imageProviders: [
    { id: 'openrouter', available: false, models: [] },
    { id: 'google', available: false, models: [] },
  ],
};

const actor = (role: string) => ({
  ok: true,
  value: { email: `${role}@orakel.local`, roles: [role] },
});

/** Os elementos da página, em profundidade, para achar a view, o aviso ou a tela de permissão. */
function elements(node: unknown): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (node === null || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<{ children?: unknown }>;
  return [element, ...elements(element.props.children)];
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  mocks.env = { GENERATOR_SERVICE_URL: 'http://motor.local', GENERATOR_SERVICE_TOKEN: 'segredo' };
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('página /provedor-de-ia', () => {
  it.each(['editor', 'revisor', 'operacao'])(
    '%s: ForbiddenScreen, sem chamar o motor',
    async (role) => {
      mocks.currentActor.mockResolvedValue(actor(role));
      const page = await ProviderSettingsPage();
      expect(page?.type).toBe(ForbiddenScreen);
      expect((page?.props as { action: string }).action).toBe('generation.configure');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('admin: a configuração lida do motor', async () => {
    mocks.currentActor.mockResolvedValue(actor('admin'));
    fetchMock.mockResolvedValue(Response.json(settings));
    const view = elements(await ProviderSettingsPage()).find(
      (e) => e.type === ProviderSettingsView,
    );
    expect((view?.props as { settings: unknown }).settings).toEqual(settings);
  });

  it('admin: o formulário abaixo da view, com as opções do motor e as duas actions', async () => {
    mocks.currentActor.mockResolvedValue(actor('admin'));
    fetchMock.mockResolvedValue(Response.json(settings));
    const all = elements(await ProviderSettingsPage());
    const form = all.find((e) => e.type === ProviderSettingsForm);
    expect(all.findIndex((e) => e.type === ProviderSettingsView)).toBeLessThan(
      all.findIndex((e) => e.type === ProviderSettingsForm),
    );
    const props = form?.props as {
      options: {
        recipes: unknown[];
        imageProviders: { id: string; label: string; available: boolean }[];
        defaults: { provider: unknown; image: unknown };
      };
      save: unknown;
      test: unknown;
    };
    expect(props.options.recipes).toHaveLength(10);
    expect(props.options.defaults.provider).toBe('anthropic');
    // A seção de imagem chega ao formulário: os dois provedores, sem chave, e nada escolhido.
    expect(props.options.imageProviders.map(({ label, available }) => [label, available])).toEqual([
      ['OpenRouter', false],
      ['Google', false],
    ]);
    expect(props.options.defaults.image).toEqual({ provider: null, model: '' });
    expect(typeof props.save).toBe('function');
    expect(typeof props.test).toBe('function');
  });

  it('admin com o motor fora do ar ou não configurado: o aviso, não a view', async () => {
    mocks.currentActor.mockResolvedValue(actor('admin'));
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const down = elements(await ProviderSettingsPage());
    expect(down.some((e) => e.type === Alert)).toBe(true);
    expect(down.some((e) => e.type === ProviderSettingsView)).toBe(false);
    expect(down.some((e) => e.type === ProviderSettingsForm)).toBe(false);

    mocks.env = {};
    const unset = elements(await ProviderSettingsPage());
    expect(unset.some((e) => e.type === Alert)).toBe(true);
  });

  it('sem pessoa identificada, nada', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });
    expect(await ProviderSettingsPage()).toBeNull();
  });
});
