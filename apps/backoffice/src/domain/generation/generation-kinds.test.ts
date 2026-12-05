import {
  BRIEF_SUGGESTIONS_RECIPE_ID,
  SITE_PROFILE_RECIPE_ID,
  type GenerationGroupTotal,
} from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';

import {
  ARTICLE_KIND,
  OTHER_KIND,
  generationKind,
  groupKind,
  monthPeriod,
  parseCostMonth,
  readGenerationCost,
  recentCostMonths,
  totalsByKind,
} from './generation-kinds.ts';

const now = new Date('2026-12-04T15:00:00Z');

describe('groupKind e generationKind', () => {
  it('produção de artigo é Artigo; receita da tabela, o tipo dela; desconhecida, Outros', () => {
    expect(groupKind({ kind: 'article_production' })).toBe(ARTICLE_KIND);
    expect(groupKind({ kind: 'recipe', recipeId: SITE_PROFILE_RECIPE_ID })).toBe('Perfil do site');
    expect(groupKind({ kind: 'recipe', recipeId: BRIEF_SUGGESTIONS_RECIPE_ID })).toBe('Pautas');
    expect(groupKind({ kind: 'recipe', recipeId: 'receita-nova' })).toBe(OTHER_KIND);
    expect(groupKind({ kind: 'recipe', recipeId: 'constructor' })).toBe(OTHER_KIND);
    expect(
      generationKind({
        kind: 'recipe_run',
        runId: '1',
        recipe: { id: 'receita-nova', version: 1 },
        outcome: { status: 'succeeded' },
        costUsd: 0.1,
        startedAt: '2026-12-01T00:00:00Z',
      }),
    ).toBe(OTHER_KIND);
    expect(
      generationKind({
        kind: 'recipe_run',
        runId: '2',
        recipe: { id: BRIEF_SUGGESTIONS_RECIPE_ID, version: 1 },
        outcome: { status: 'succeeded' },
        costUsd: 0.1,
        startedAt: '2026-12-01T00:00:00Z',
      }),
    ).toBe('Pautas');
  });
});

describe('totalsByKind', () => {
  it('soma os grupos de mesmo tipo e põe Artigo primeiro e Outros por último', () => {
    const groups: GenerationGroupTotal[] = [
      {
        group: { kind: 'recipe', recipeId: 'a' },
        knownCostUsd: 0.1,
        runCount: 1,
        unknownCostRunCount: 0,
      },
      {
        group: { kind: 'recipe', recipeId: SITE_PROFILE_RECIPE_ID },
        knownCostUsd: 0.2,
        runCount: 2,
        unknownCostRunCount: 1,
      },
      {
        group: { kind: 'recipe', recipeId: 'b' },
        knownCostUsd: 0.3,
        runCount: 1,
        unknownCostRunCount: 1,
      },
      {
        group: { kind: 'article_production' },
        knownCostUsd: 1,
        runCount: 5,
        unknownCostRunCount: 0,
      },
    ];
    const totals = totalsByKind(groups);
    expect(totals.map((total) => total.kind)).toEqual([ARTICLE_KIND, 'Perfil do site', OTHER_KIND]);
    expect(totals[2]).toEqual({
      kind: OTHER_KIND,
      knownCostUsd: 0.4,
      runCount: 2,
      unknownCostRunCount: 1,
    });
    const sum = totals.reduce((acc, total) => acc + total.knownCostUsd, 0);
    expect(sum).toBeCloseTo(1.6);
  });

  it('sem grupos, sem totais', () => {
    expect(totalsByKind([])).toEqual([]);
  });
});

describe('parseCostMonth', () => {
  it('aceita AAAA-MM válido', () => {
    expect(parseCostMonth('2026-02', now)).toBe('2026-02');
  });

  it.each([undefined, '', '2026-13', '2026-2', '2026-02-01', ['2026-02', '2026-03'], 'abc'])(
    '%j cai no mês atual em UTC',
    (value) => {
      expect(parseCostMonth(value, now)).toBe('2026-12');
    },
  );

  it('o mês atual é o de UTC, não o local', () => {
    expect(parseCostMonth(undefined, new Date('2026-12-01T01:00:00Z'))).toBe('2026-12');
    expect(parseCostMonth(undefined, new Date('2026-11-30T23:59:59Z'))).toBe('2026-11');
  });
});

describe('monthPeriod', () => {
  it.each([
    ['2026-12', '2026-12-01', '2026-12-31'],
    ['2026-02', '2026-02-01', '2026-02-28'],
    ['2028-02', '2028-02-01', '2028-02-29'],
    ['2026-11', '2026-11-01', '2026-11-30'],
  ])('%s → %s a %s', (month, from, to) => {
    expect(monthPeriod(month)).toEqual({ from, to });
  });
});

describe('recentCostMonths', () => {
  it('os 12 últimos meses, do mais recente, atravessando o ano', () => {
    const months = recentCostMonths(now, '2026-12');
    expect(months).toHaveLength(12);
    expect(months[0]).toBe('2026-12');
    expect(months[11]).toBe('2026-01');
  });

  it('inclui o escolhido fora da janela, na ordem', () => {
    const months = recentCostMonths(now, '2024-05', 2);
    expect(months).toEqual(['2026-12', '2026-11', '2024-05']);
  });
});

describe('readGenerationCost', () => {
  const body = {
    siteId: 'jardim',
    from: '2026-11-01',
    to: '2026-11-30',
    generations: [
      {
        kind: 'article_production',
        status: 'stopped',
        stopReason: 'cost_ceiling',
        productionId: '9',
        pipelineId: 'article',
        contentId: null,
        startedAt: '2026-11-02T10:00:00.000Z',
        knownCostUsd: 0.25,
        runCount: 4,
        unknownCostRunCount: 0,
      },
      {
        kind: 'recipe_run',
        runId: '42',
        recipe: { id: 'receita-nova', version: 1 },
        outcome: { status: 'succeeded' },
        costUsd: null,
        startedAt: '2026-11-01T00:30:00.000Z',
      },
    ],
    groups: [
      {
        group: { kind: 'article_production' },
        knownCostUsd: 0.25,
        runCount: 4,
        unknownCostRunCount: 0,
      },
      {
        group: { kind: 'recipe', recipeId: 'receita-nova' },
        knownCostUsd: 0,
        runCount: 1,
        unknownCostRunCount: 1,
      },
    ],
    knownCostUsd: 0.25,
    runCount: 5,
    unknownCostRunCount: 1,
  };
  const options = (fetch: typeof globalThis.fetch) => ({
    baseUrl: 'http://motor.local',
    token: 't',
    fetch,
  });

  it('pede o mês inteiro ao motor e traduz grupos e linhas em tipos', async () => {
    const urls: string[] = [];
    const fetch = vi.fn((url: URL) => {
      urls.push(url.href);
      return Promise.resolve(Response.json(body));
    }) as unknown as typeof globalThis.fetch;
    const cost = await readGenerationCost(options(fetch), 'jardim', '2026-11');
    expect(urls).toEqual([
      'http://motor.local/v1/sites/jardim/generations?from=2026-11-01&to=2026-11-30',
    ]);
    expect(cost?.total).toEqual({ knownCostUsd: 0.25, runCount: 5, unknownCostRunCount: 1 });
    expect(cost?.kinds.map((kind) => kind.kind)).toEqual([ARTICLE_KIND, OTHER_KIND]);
    expect(cost?.rows.map((row) => row.kind)).toEqual([ARTICLE_KIND, OTHER_KIND]);
  });

  it('motor fora do ar, fora do contrato ou não configurado: null', async () => {
    const down = vi.fn(() => Promise.reject(new TypeError('fetch failed')));
    expect(await readGenerationCost(options(down), 'jardim', '2026-11')).toBeNull();
    const broken = vi.fn(() =>
      Promise.resolve(Response.json({ ...body, knownCostUsd: 9 })),
    ) as unknown as typeof globalThis.fetch;
    expect(await readGenerationCost(options(broken), 'jardim', '2026-11')).toBeNull();
    expect(await readGenerationCost(null, 'jardim', '2026-11')).toBeNull();
  });
});
