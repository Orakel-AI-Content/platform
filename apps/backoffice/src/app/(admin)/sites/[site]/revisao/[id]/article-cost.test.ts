import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readArticleCost } from './article-cost.ts';

// Leitura do custo do artigo (#1125): motor não configurado ou com falha é `unavailable`, sem
// produção é `none`, e o custo vem como o motor o devolve.

type GeneratorEnv = { GENERATOR_SERVICE_URL?: string; GENERATOR_SERVICE_TOKEN?: string };

const mocks = vi.hoisted(() => {
  const env: GeneratorEnv = {};
  return { env, getArticleCost: vi.fn() };
});

vi.mock('@/env.ts', () => ({ getEnv: () => mocks.env }));
vi.mock('@/domain/generator/client.ts', () => ({ getArticleCost: mocks.getArticleCost }));

const options = { baseUrl: 'http://generator:3100', token: 'token-do-backoffice' };
const empty = {
  siteId: 'exemplo-a',
  contentId: 7,
  productions: [],
  knownCostUsd: 0,
  runCount: 0,
  unknownCostRunCount: 0,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.GENERATOR_SERVICE_URL = options.baseUrl;
  mocks.env.GENERATOR_SERVICE_TOKEN = options.token;
});

describe('readArticleCost', () => {
  it('pede ao motor o custo do conteúdo do site', async () => {
    const cost = { ...empty, productions: [{ productionId: 'p1' }] };
    mocks.getArticleCost.mockResolvedValue({ ok: true, value: cost });

    expect(await readArticleCost('exemplo-a', 7)).toEqual({ state: 'cost', cost });
    expect(mocks.getArticleCost).toHaveBeenCalledWith(options, 'exemplo-a', 7);
  });

  it('sem produção no motor: none', async () => {
    mocks.getArticleCost.mockResolvedValue({ ok: true, value: empty });
    expect(await readArticleCost('exemplo-a', 7)).toEqual({ state: 'none' });
  });

  it.each(['unreachable', 'unauthorized', 'contract', 'generator'])(
    'falha %s do motor: unavailable',
    async (kind) => {
      mocks.getArticleCost.mockResolvedValue({ ok: false, error: { kind, message: 'x' } });
      expect(await readArticleCost('exemplo-a', 7)).toEqual({ state: 'unavailable' });
    },
  );

  it.each(['GENERATOR_SERVICE_URL', 'GENERATOR_SERVICE_TOKEN'] as const)(
    'sem %s: unavailable, sem chamar o motor',
    async (name) => {
      delete mocks.env[name];
      expect(await readArticleCost('exemplo-a', 7)).toEqual({ state: 'unavailable' });
      expect(mocks.getArticleCost).not.toHaveBeenCalled();
    },
  );
});
