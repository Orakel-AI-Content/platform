import { RunSchema } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import type { executions } from '../db/schema.ts';
import { matchQueryRoute, parsePeriod, periodBounds, toRun } from './runs.ts';

const row = {
  id: 42,
  siteId: 'exemplo',
  contentId: 7,
  recipeId: 'example',
  recipeVersion: 2,
  inputs: {
    mode: 'generate',
    recipeId: 'example',
    source: { siteId: 'exemplo', contentId: 7 },
    profile: { theme_audience: 'Jardinagem' },
  },
  prompt: 'Prompt montado que não sai na consulta',
  model: 'anthropic:claude-haiku-5-5',
  inputTokens: 100,
  outputTokens: 50,
  costUsd: 0.000375,
  durationMs: 1200,
  outcome: 'succeeded',
  failureReason: null,
  startedAt: new Date('2026-12-01T10:00:00Z'),
  finishedAt: new Date('2026-12-01T10:00:01.2Z'),
  stepId: null,
} satisfies typeof executions.$inferSelect;

describe('toRun', () => {
  it('devolve a execução no formato do contrato, sem o prompt nem o que sobra do pedido', () => {
    const run = toRun(row);
    expect(RunSchema.parse(run)).toEqual(run);
    expect(run).toEqual({
      id: '42',
      source: { siteId: 'exemplo', contentId: 7 },
      recipe: { id: 'example', version: 2 },
      inputs: { mode: 'generate', profile: { theme_audience: 'Jardinagem' } },
      model: 'anthropic:claude-haiku-5-5',
      usage: { inputTokens: 100, outputTokens: 50 },
      costUsd: 0.000375,
      durationMs: 1200,
      startedAt: '2026-12-01T10:00:00.000Z',
      outcome: { status: 'succeeded' },
    });
    expect(JSON.stringify(run)).not.toContain('Prompt montado');
  });

  it('falha antes do modelo: tokens zerados, custo nulo e o motivo no desfecho', () => {
    const run = toRun({
      ...row,
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      outcome: 'failed',
      failureReason: 'provider_unavailable',
    });
    expect(run.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(run.costUsd).toBeNull();
    expect(run.outcome).toEqual({ status: 'failed', reason: 'provider_unavailable' });
  });

  it('sem site, a origem é nula; site sem conteúdo, a origem não tem contentId', () => {
    expect(toRun({ ...row, siteId: null, contentId: null }).source).toBeNull();
    expect(toRun({ ...row, contentId: null }).source).toEqual({ siteId: 'exemplo' });
  });
});

describe('parsePeriod e periodBounds', () => {
  it('aceita o mesmo dia e cobre o dia inteiro em UTC', () => {
    const period = parsePeriod(new URLSearchParams('from=2026-12-01&to=2026-12-01'));
    expect(period).toEqual({ from: '2026-12-01', to: '2026-12-01' });
    expect(periodBounds({ from: '2026-12-01', to: '2026-12-31' })).toEqual({
      start: new Date('2026-12-01T00:00:00Z'),
      end: new Date('2027-01-01T00:00:00Z'),
    });
  });

  it.each([
    '',
    'from=2026-12-01',
    'from=2026-12-02&to=2026-12-01',
    'from=2026-13-01&to=2026-12-01',
  ])('recusa %s', (query) => {
    expect(parsePeriod(new URLSearchParams(query))).toBeNull();
  });
});

describe('matchQueryRoute', () => {
  it('reconhece as consultas, com os segmentos decodificados', () => {
    expect(matchQueryRoute('/v1/runs/5')).toEqual({ kind: 'run', id: '5' });
    expect(matchQueryRoute('/v1/sites/meu%20site/contents/3/runs')).toEqual({
      kind: 'content-runs',
      siteId: 'meu site',
      contentId: '3',
    });
    expect(matchQueryRoute('/v1/sites/meu%20site/contents/3/cost')).toEqual({
      kind: 'article-cost',
      siteId: 'meu site',
      contentId: '3',
    });
    expect(matchQueryRoute('/v1/sites/meu%20site/contents/3/research')).toEqual({
      kind: 'content-research',
      siteId: 'meu site',
      contentId: '3',
    });
    expect(matchQueryRoute('/v1/sites/exemplo/cost')).toEqual({
      kind: 'site-cost',
      siteId: 'exemplo',
    });
    expect(matchQueryRoute('/v1/sites/meu%20site/generations')).toEqual({
      kind: 'site-generations',
      siteId: 'meu site',
    });
  });

  it('devolve null para o que não é consulta e bad_request para codificação inválida', () => {
    expect(matchQueryRoute('/v1/run-recipe')).toBeNull();
    expect(matchQueryRoute('/v1/runs/')).toEqual({ kind: 'run', id: '' });
    expect(matchQueryRoute('/v2/runs/1')).toBeNull();
    expect(matchQueryRoute('/v1/sites/exemplo/contents/3/costs')).toBeNull();
    expect(matchQueryRoute('/v1/sites/exemplo/contents/3/cost/1')).toBeNull();
    expect(matchQueryRoute('/v1/sites/exemplo/generations/1')).toBeNull();
    expect(matchQueryRoute('/v1/sites/exemplo/contents/3/research/1')).toBeNull();
    expect(matchQueryRoute('/v1/sites/%E0%A4%A/cost')).toBe('bad_request');
  });
});
