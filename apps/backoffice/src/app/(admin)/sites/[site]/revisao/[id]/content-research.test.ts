import type { ContentResearch } from '@orakel/generator-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pendingSuggestions, readContentResearch, sourcesState } from './content-research.ts';

// Leitura das fontes e sugestões (#1177, #1178): motor não configurado ou com falha é
// `unavailable`; a resposta vem como o motor a devolve. As sugestões já aplicadas saem, e as
// fontes viram o estado do bloco: sem nenhuma, `none`.

type GeneratorEnv = { GENERATOR_SERVICE_URL?: string; GENERATOR_SERVICE_TOKEN?: string };

const mocks = vi.hoisted(() => {
  const env: GeneratorEnv = {};
  return { env, getContentResearch: vi.fn() };
});

vi.mock('@/env.ts', () => ({ getEnv: () => mocks.env }));
vi.mock('@/domain/generator/client.ts', () => ({ getContentResearch: mocks.getContentResearch }));
vi.mock('@/domain/content/taxonomies.ts', () => ({
  sameTaxonomyName: (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase(),
}));

const options = { baseUrl: 'http://generator:3100', token: 'token-do-backoffice' };
const research: ContentResearch = {
  siteId: 'exemplo-a',
  contentId: 7,
  sources: [],
  suggestions: [{ kind: 'tag', name: 'Café' }],
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.GENERATOR_SERVICE_URL = options.baseUrl;
  mocks.env.GENERATOR_SERVICE_TOKEN = options.token;
});

describe('readContentResearch', () => {
  it('pede ao motor as fontes e as sugestões do conteúdo do site', async () => {
    mocks.getContentResearch.mockResolvedValue({ ok: true, value: research });

    expect(await readContentResearch('exemplo-a', 7)).toEqual({ state: 'research', research });
    expect(mocks.getContentResearch).toHaveBeenCalledWith(options, 'exemplo-a', 7);
  });

  it.each(['unreachable', 'unauthorized', 'contract', 'generator'])(
    'falha %s do motor: unavailable',
    async (kind) => {
      mocks.getContentResearch.mockResolvedValue({ ok: false, error: { kind, message: 'x' } });
      expect(await readContentResearch('exemplo-a', 7)).toEqual({ state: 'unavailable' });
    },
  );

  it.each(['GENERATOR_SERVICE_URL', 'GENERATOR_SERVICE_TOKEN'] as const)(
    'sem %s: unavailable, sem chamar o motor',
    async (name) => {
      delete mocks.env[name];
      expect(await readContentResearch('exemplo-a', 7)).toEqual({ state: 'unavailable' });
      expect(mocks.getContentResearch).not.toHaveBeenCalled();
    },
  );
});

describe('pendingSuggestions', () => {
  it('tira as já aplicadas (mesmo tipo e nome, sem diferenciar maiúsculas) e as repetidas', () => {
    expect(
      pendingSuggestions(
        [
          { kind: 'tag', name: 'iniciantes' },
          { kind: 'category', name: 'Iniciantes' },
          { kind: 'tag', name: 'Café' },
          { kind: 'tag', name: ' café ' },
        ],
        [
          { kind: 'tag', name: 'Iniciantes' },
          { kind: 'series', name: 'Café' },
        ],
      ),
    ).toEqual([
      { kind: 'category', name: 'Iniciantes' },
      { kind: 'tag', name: 'Café' },
    ]);
  });
});

describe('sourcesState', () => {
  it('motor indisponível: unavailable', () => {
    expect(sourcesState({ state: 'unavailable' })).toEqual({ state: 'unavailable' });
  });

  it('sem fontes: none, mesmo com sugestões', () => {
    expect(sourcesState({ state: 'research', research })).toEqual({ state: 'none' });
  });

  it('com fontes: só as fontes, na ordem do motor', () => {
    const sources = [
      { title: 'Guia', url: 'https://exemplo.com/guia' },
      { title: 'Clima', url: 'https://exemplo.org/clima' },
    ];
    expect(sourcesState({ state: 'research', research: { ...research, sources } })).toEqual({
      state: 'sources',
      sources,
    });
  });
});
