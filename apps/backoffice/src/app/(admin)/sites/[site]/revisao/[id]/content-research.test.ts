import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readContentSources } from './content-research.ts';

// Leitura das fontes do artigo (#1177): motor não configurado ou com falha é `unavailable`, sem
// fontes é `none`, e as fontes vêm como o motor as devolve, sem as sugestões de taxonomia.

type GeneratorEnv = { GENERATOR_SERVICE_URL?: string; GENERATOR_SERVICE_TOKEN?: string };

const mocks = vi.hoisted(() => {
  const env: GeneratorEnv = {};
  return { env, getContentResearch: vi.fn() };
});

vi.mock('@/env.ts', () => ({ getEnv: () => mocks.env }));
vi.mock('@/domain/generator/client.ts', () => ({ getContentResearch: mocks.getContentResearch }));

const options = { baseUrl: 'http://generator:3100', token: 'token-do-backoffice' };
const empty = { siteId: 'exemplo-a', contentId: 7, sources: [], suggestions: [] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.GENERATOR_SERVICE_URL = options.baseUrl;
  mocks.env.GENERATOR_SERVICE_TOKEN = options.token;
});

describe('readContentSources', () => {
  it('pede ao motor as fontes do conteúdo do site e devolve só as fontes', async () => {
    const sources = [{ title: 'Guia', url: 'https://exemplo.com/guia' }];
    mocks.getContentResearch.mockResolvedValue({
      ok: true,
      value: { ...empty, sources, suggestions: [{ kind: 'category', name: 'Viagem' }] },
    });

    expect(await readContentSources('exemplo-a', 7)).toEqual({ state: 'sources', sources });
    expect(mocks.getContentResearch).toHaveBeenCalledWith(options, 'exemplo-a', 7);
  });

  it('sem fontes no motor: none', async () => {
    mocks.getContentResearch.mockResolvedValue({ ok: true, value: empty });
    expect(await readContentSources('exemplo-a', 7)).toEqual({ state: 'none' });
  });

  it.each(['unreachable', 'unauthorized', 'contract', 'generator'])(
    'falha %s do motor: unavailable',
    async (kind) => {
      mocks.getContentResearch.mockResolvedValue({ ok: false, error: { kind, message: 'x' } });
      expect(await readContentSources('exemplo-a', 7)).toEqual({ state: 'unavailable' });
    },
  );

  it.each(['GENERATOR_SERVICE_URL', 'GENERATOR_SERVICE_TOKEN'] as const)(
    'sem %s: unavailable, sem chamar o motor',
    async (name) => {
      delete mocks.env[name];
      expect(await readContentSources('exemplo-a', 7)).toEqual({ state: 'unavailable' });
      expect(mocks.getContentResearch).not.toHaveBeenCalled();
    },
  );
});
