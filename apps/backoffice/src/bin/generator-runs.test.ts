import type { ContentRuns, Run, SiteCost } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';

import type { GeneratorFailure, GeneratorResult } from '../domain/generator/client.ts';
import {
  formatCost,
  parseQuery,
  runGeneratorRuns,
  type GeneratorQueries,
} from './generator-runs.ts';

const TOKEN = 't'.repeat(32);
const env = { GENERATOR_SERVICE_URL: 'http://generator:8080', GENERATOR_SERVICE_TOKEN: TOKEN };
const options = { baseUrl: 'http://generator:8080', token: TOKEN };

const run: Run = {
  id: '42',
  source: { siteId: 'jardim', contentId: 7 },
  recipe: { id: 'example', version: 3 },
  inputs: {
    mode: 'adjust',
    profile: { theme_audience: 'Jardinagem.', editorial_style: 'Leve.' },
    extraInstructions: 'Tom leve.',
    currentOutput: { text: 'Plante em setembro.' },
    comment: 'Mais curto.',
    summary: '',
  },
  model: 'claude-sonnet-5-5',
  usage: { inputTokens: 120, outputTokens: 40 },
  costUsd: 0.00123,
  durationMs: 1830,
  startedAt: '2026-11-30T12:00:00.000Z',
  outcome: { status: 'succeeded' },
};
const unknownRun: Run = {
  ...run,
  id: '43',
  model: 'sem-preco',
  costUsd: null,
  outcome: { status: 'failed', reason: 'provedor fora do ar' },
};
const contentRuns: ContentRuns = {
  siteId: 'jardim',
  contentId: 7,
  runs: [run, unknownRun],
  knownCostUsd: 0.00123,
  runCount: 2,
  unknownCostRunCount: 1,
};
const siteCost: SiteCost = {
  siteId: 'jardim',
  from: '2026-11-01',
  to: '2026-11-30',
  knownCostUsd: 0.0456,
  runCount: 12,
  unknownCostRunCount: 3,
};

const ok = <T>(value: T): Promise<GeneratorResult<T>> => Promise.resolve({ ok: true, value });
const failure = (error: GeneratorFailure): Promise<GeneratorResult<never>> =>
  Promise.resolve({ ok: false, error });

function queries(result?: GeneratorFailure) {
  return {
    getRun: vi.fn<GeneratorQueries['getRun']>((_, id) =>
      result ? failure(result) : ok(id === '43' ? unknownRun : run),
    ),
    getContentRuns: vi.fn<GeneratorQueries['getContentRuns']>(() =>
      result ? failure(result) : ok(contentRuns),
    ),
    getSiteCost: vi.fn<GeneratorQueries['getSiteCost']>(() =>
      result ? failure(result) : ok(siteCost),
    ),
  } satisfies GeneratorQueries;
}

const text = (outcome: Awaited<ReturnType<typeof runGeneratorRuns>>) =>
  outcome.ok ? outcome.lines.join('\n') : outcome.message;

describe('parseQuery', () => {
  it.each([
    [['run', '42'], { kind: 'run', runId: '42' }],
    [['content', 'jardim', '7'], { kind: 'content', siteId: 'jardim', contentId: 7 }],
    [
      ['cost', 'jardim', '2026-11-01', '2026-11-30'],
      { kind: 'cost', siteId: 'jardim', from: '2026-11-01', to: '2026-11-30' },
    ],
  ])('%j', (args, query) => {
    expect(parseQuery(args)).toEqual(query);
  });

  it.each([
    [[]],
    [['outra', '42']],
    [['run']],
    [['run', '']],
    [['content', 'jardim', '0']],
    [['content', 'jardim', '7a']],
    [['cost', 'jardim', '01/11/2026', '2026-11-30']],
    [['cost', 'jardim', '2026-12-01', '2026-11-30']],
    [['cost', 'jardim', '2026-11-01']],
  ])('%j é inválida', (args) => {
    expect(parseQuery(args)).toBeNull();
  });
});

describe('formatCost', () => {
  it('desconhecido não vira zero', () => {
    expect(formatCost(null)).toBe('desconhecido');
    expect(formatCost(0)).toBe('US$ 0');
    expect(formatCost(0.00123)).toBe('US$ 0.00123');
  });
});

describe('runGeneratorRuns', () => {
  it('uma execução: receita e versão, modelo, entradas, custo e duração', async () => {
    const q = queries();
    const outcome = await runGeneratorRuns(['run', '42'], env, q);
    expect(q.getRun).toHaveBeenCalledWith(options, '42');
    expect(outcome.ok).toBe(true);
    const output = text(outcome);
    expect(output).toContain('receita: example v3');
    expect(output).toContain('modelo: claude-sonnet-5-5');
    expect(output).toContain(
      'entradas: modo adjust; perfil: theme_audience, editorial_style; instruções extras: 9 caracteres; comentário: Mais curto.',
    );
    expect(output).toContain('tokens: 120 de entrada, 40 de saída');
    expect(output).toContain('custo: US$ 0.00123');
    expect(output).toContain('duração: 1830 ms');
    expect(output).toContain('origem: site jardim, conteúdo 7');
    expect(output).toContain('desfecho: sucesso');
  });

  it('execução com custo desconhecido mostra "desconhecido", não zero', async () => {
    const output = text(await runGeneratorRuns(['run', '43'], env, queries()));
    expect(output).toContain('custo: desconhecido');
    expect(output).toContain('desfecho: falha: provedor fora do ar');
    expect(output).not.toMatch(/custo: US\$/);
  });

  it('um site num período: total, número de execuções e quantas têm custo desconhecido', async () => {
    const q = queries();
    const outcome = await runGeneratorRuns(['cost', 'jardim', '2026-11-01', '2026-11-30'], env, q);
    expect(q.getSiteCost).toHaveBeenCalledWith(options, 'jardim', {
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(outcome).toEqual({
      ok: true,
      lines: [
        'site jardim, de 2026-11-01 a 2026-11-30',
        '  total conhecido: US$ 0.0456',
        '  execuções: 12',
        '  com custo desconhecido (fora do total): 3',
      ],
    });
  });

  it('as execuções de um conteúdo, com os totais e cada execução', async () => {
    const q = queries();
    const output = text(await runGeneratorRuns(['content', 'jardim', '7'], env, q));
    expect(q.getContentRuns).toHaveBeenCalledWith(options, 'jardim', 7);
    expect(output).toContain('conteúdo 7 do site jardim');
    expect(output).toContain('execuções: 2');
    expect(output).toContain('com custo desconhecido (fora do total): 1');
    expect(output).toContain('execução 42');
    expect(output).toContain('execução 43');
  });

  it.each([
    ['run', '42'],
    ['content', 'jardim', '7'],
    ['cost', 'jardim', '2026-11-01', '2026-11-30'],
  ])('motor fora do ar (%s): aviso, sem nenhum valor', async (...args) => {
    const message = 'o motor não respondeu em http://generator:8080: sem resposta em 4 s';
    const outcome = await runGeneratorRuns(args, env, queries({ kind: 'unreachable', message }));
    expect(outcome).toEqual({
      ok: false,
      message: `aviso: o motor não respondeu, nenhum valor foi consultado (${message})`,
    });
    expect(text(outcome)).not.toMatch(/US\$|custo:|total conhecido|execuções:/);
  });

  it.each(['unauthorized', 'contract', 'generator'] as const)(
    'falha %s repassa a mensagem do cliente, sem a credencial',
    async (kind) => {
      const outcome = await runGeneratorRuns(
        ['run', '42'],
        env,
        queries({ kind, message: 'falhou' }),
      );
      expect(outcome).toEqual({ ok: false, message: 'falhou' });
      expect(JSON.stringify(outcome)).not.toContain(TOKEN);
    },
  );

  it('consulta inválida não chama o motor e mostra o uso', async () => {
    const q = queries();
    const outcome = await runGeneratorRuns(['cost', 'jardim', 'ontem', 'hoje'], env, q);
    expect(outcome.ok).toBe(false);
    expect(text(outcome)).toContain('uso: node src/bin/generator-runs.ts');
    expect(q.getSiteCost).not.toHaveBeenCalled();
  });

  it.each([
    [{ GENERATOR_SERVICE_URL: undefined }, 'defina GENERATOR_SERVICE_URL para chamar o motor'],
    [{ GENERATOR_SERVICE_TOKEN: undefined }, 'defina GENERATOR_SERVICE_TOKEN para chamar o motor'],
  ])('ambiente incompleto %j cita o nome, não chama o motor', async (partial, message) => {
    const q = queries();
    expect(await runGeneratorRuns(['run', '42'], { ...env, ...partial }, q)).toEqual({
      ok: false,
      message,
    });
    expect(q.getRun).not.toHaveBeenCalled();
  });

  it('nenhuma saída traz a credencial', async () => {
    for (const args of [
      ['run', '42'],
      ['content', 'jardim', '7'],
    ]) {
      expect(text(await runGeneratorRuns(args, env, queries()))).not.toContain(TOKEN);
    }
  });
});
