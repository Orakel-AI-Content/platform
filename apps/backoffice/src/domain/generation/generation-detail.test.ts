import type { ArticleCost, Run } from '@orakel/generator-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Actor } from '../access/rbac.ts';
import { readGenerationDetail } from './generation-detail.ts';

// Detalhe de uma geração (#1127): permissão de leitura do site, site conferido na origem e
// qualquer falha do motor como "indisponível".

const mocks = vi.hoisted(() => ({ getRun: vi.fn(), getArticleCost: vi.fn() }));

vi.mock('../generator/client.ts', () => ({
  getRun: mocks.getRun,
  getArticleCost: mocks.getArticleCost,
}));

const options = { baseUrl: 'http://generator:3100', token: 'token-do-backoffice' };
const reader: Actor = { email: 'leitor@exemplo.com', roles: ['revisor'] };
const nobody: Actor = { email: 'ninguem@exemplo.com', roles: [] };

const run: Run = {
  id: 'r1',
  source: { siteId: 'exemplo-a' },
  recipe: { id: 'site-profile', version: 2 },
  inputs: { mode: 'generate', profile: {}, extraInstructions: 'Tom leve.' },
  model: 'claude-sonnet-5-5',
  usage: { inputTokens: 1200, outputTokens: 300 },
  costUsd: 0.0123,
  durationMs: 4200,
  startedAt: '2026-12-02T10:00:00.000Z',
  outcome: { status: 'succeeded' },
};

const production = {
  productionId: 'p2',
  status: 'completed' as const,
  requestedAt: '2026-12-02T10:00:00.000Z',
  stages: [
    { stageId: 'draft', attempts: 1, knownCostUsd: 0.02, runCount: 1, unknownCostRunCount: 0 },
  ],
  knownCostUsd: 0.02,
  runCount: 1,
  unknownCostRunCount: 0,
};

const articleCost: ArticleCost = {
  siteId: 'exemplo-a',
  contentId: 7,
  productions: [{ ...production, productionId: 'p1' }, production],
  knownCostUsd: 0.04,
  runCount: 2,
  unknownCostRunCount: 0,
};

const runRef = { kind: 'recipe_run', runId: 'r1' } as const;
const articleRef = { kind: 'article_production', productionId: 'p2', contentId: 7 } as const;

beforeEach(() => {
  vi.resetAllMocks();
});

describe('readGenerationDetail', () => {
  it('sem site.read: recusa sem chamar o motor', async () => {
    const result = await readGenerationDetail(nobody, options, 'exemplo-a', runRef);
    expect(result.ok).toBe(false);
    expect(mocks.getRun).not.toHaveBeenCalled();
  });

  it('geração assistida do site: a execução do motor', async () => {
    mocks.getRun.mockResolvedValue({ ok: true, value: run });
    const result = await readGenerationDetail(reader, options, 'exemplo-a', runRef);
    expect(result).toEqual({ ok: true, value: { state: 'run', run } });
    expect(mocks.getRun).toHaveBeenCalledWith(options, 'r1');
  });

  it.each([
    ['de outro site', { siteId: 'exemplo-b' }],
    ['sem origem', null],
  ])('execução %s: não encontrada', async (_, source) => {
    mocks.getRun.mockResolvedValue({ ok: true, value: { ...run, source } });
    const result = await readGenerationDetail(reader, options, 'exemplo-a', runRef);
    expect(result).toEqual({ ok: true, value: { state: 'not_found' } });
  });

  it('artigo: a produção da linha, pelo id, no custo do conteúdo deste site', async () => {
    mocks.getArticleCost.mockResolvedValue({ ok: true, value: articleCost });
    const result = await readGenerationDetail(reader, options, 'exemplo-a', articleRef);
    expect(result).toEqual({ ok: true, value: { state: 'article', production } });
    expect(mocks.getArticleCost).toHaveBeenCalledWith(options, 'exemplo-a', 7);
  });

  it('produção que não está entre as do conteúdo: não encontrada', async () => {
    mocks.getArticleCost.mockResolvedValue({ ok: true, value: articleCost });
    const ref = { ...articleRef, productionId: 'p9' };
    const result = await readGenerationDetail(reader, options, 'exemplo-a', ref);
    expect(result).toEqual({ ok: true, value: { state: 'not_found' } });
  });

  it('custo do conteúdo de outro site: não encontrado', async () => {
    mocks.getArticleCost.mockResolvedValue({
      ok: true,
      value: { ...articleCost, siteId: 'exemplo-b' },
    });
    const result = await readGenerationDetail(reader, options, 'exemplo-a', articleRef);
    expect(result).toEqual({ ok: true, value: { state: 'not_found' } });
  });

  it.each(['unreachable', 'unauthorized', 'contract', 'generator'])(
    'falha %s do motor: indisponível',
    async (kind) => {
      const failure = { ok: false, error: { kind, message: 'x' } };
      mocks.getRun.mockResolvedValue(failure);
      mocks.getArticleCost.mockResolvedValue(failure);
      for (const ref of [runRef, articleRef]) {
        const result = await readGenerationDetail(reader, options, 'exemplo-a', ref);
        expect(result).toEqual({ ok: true, value: { state: 'unavailable' } });
      }
    },
  );

  it('motor não configurado: indisponível, sem chamar o motor', async () => {
    const result = await readGenerationDetail(reader, null, 'exemplo-a', runRef);
    expect(result).toEqual({ ok: true, value: { state: 'unavailable' } });
    expect(mocks.getRun).not.toHaveBeenCalled();
  });
});
