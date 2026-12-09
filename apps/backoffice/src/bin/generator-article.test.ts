import type { ProductionProgress } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';

import type { GeneratorFailure, GeneratorResult } from '../domain/generator/client.ts';
import {
  EXAMPLE_PIPELINE_ID,
  MAX_POLLS,
  POLL_INTERVAL_MS,
  exampleRequest,
  formatProgress,
  parseSiteId,
  runGeneratorArticle,
  type GeneratorArticleDeps,
  type GeneratorArticleEnv,
} from './generator-article.ts';

const TOKEN = 't'.repeat(32);
const env = { GENERATOR_SERVICE_URL: 'http://generator:8080', GENERATOR_SERVICE_TOKEN: TOKEN };
const options = { baseUrl: 'http://generator:8080', token: TOKEN };

const base = {
  productionId: '9',
  siteId: 'jardim',
  pipelineId: 'example',
  stages: ['brief', 'published', 'intro', 'assemble', 'deliver'],
  contentId: null,
};
const queued: ProductionProgress = {
  ...base,
  status: 'queued',
  completedStages: [],
  currentStage: null,
};
const running: ProductionProgress = {
  ...base,
  status: 'running',
  completedStages: ['brief'],
  currentStage: 'published',
};
const completed: ProductionProgress = {
  ...base,
  status: 'completed',
  completedStages: ['brief', 'published', 'intro', 'assemble', 'deliver'],
  currentStage: null,
  contentId: 12,
};
const stopped: ProductionProgress = {
  ...base,
  status: 'stopped',
  completedStages: ['brief', 'published'],
  currentStage: null,
  stopReason: 'cost_ceiling',
  stoppedAtStage: 'intro',
};

const ok = <T>(value: T): Promise<GeneratorResult<T>> => Promise.resolve({ ok: true, value });
const failure = (error: GeneratorFailure): Promise<GeneratorResult<never>> =>
  Promise.resolve({ ok: false, error });

/** Motor falso: devolve os andamentos na ordem e repete o último. */
function deps(progress: ProductionProgress[], produceError?: GeneratorFailure) {
  let call = 0;
  return {
    produceArticle: vi.fn<GeneratorArticleDeps['produceArticle']>(() =>
      produceError ? failure(produceError) : ok({ productionId: '9' }),
    ),
    getProductionProgress: vi.fn<GeneratorArticleDeps['getProductionProgress']>(() => {
      const value = progress[Math.min(call, progress.length - 1)];
      call += 1;
      return value === undefined ? failure({ kind: 'contract', message: 'x' }) : ok(value);
    }),
    sleep: vi.fn<GeneratorArticleDeps['sleep']>(() => Promise.resolve()),
  } satisfies GeneratorArticleDeps;
}

async function run(
  args: string[],
  fake: GeneratorArticleDeps,
  environment: GeneratorArticleEnv = env,
) {
  const lines: string[] = [];
  const outcome = await runGeneratorArticle(args, environment, (line) => lines.push(line), fake);
  return { outcome, lines };
}

describe('parseSiteId', () => {
  it('aceita exatamente um site', () => {
    expect(parseSiteId(['jardim'])).toBe('jardim');
  });

  it.each([[[]], [['jardim', 'extra']], [['']]])('recusa %j', (args) => {
    expect(parseSiteId(args)).toBeNull();
  });
});

describe('formatProgress', () => {
  it.each([
    [queued, 'andamento: na fila, esperando vaga; concluídas: nenhuma'],
    [running, 'andamento: em produção; etapa atual: published; concluídas: brief'],
    [
      completed,
      'andamento: concluída; concluídas: brief, published, intro, assemble, deliver; conteúdo 12 entregue "em revisão"',
    ],
    [
      stopped,
      'andamento: parada na etapa intro: teto de custo atingido (cost_ceiling); concluídas: brief, published',
    ],
  ])('%j', (progress, line) => {
    expect(formatProgress(progress)).toBe(line);
  });
});

describe('runGeneratorArticle', () => {
  it('pede o artigo de exemplo, imprime o id e acompanha até concluir', async () => {
    const fake = deps([queued, running, running, completed]);
    const { outcome, lines } = await run(['jardim'], fake);

    expect(outcome).toEqual({ ok: true });
    expect(fake.produceArticle).toHaveBeenCalledWith(options, exampleRequest('jardim'));
    expect(exampleRequest('jardim')).toMatchObject({
      siteId: 'jardim',
      pipelineId: EXAMPLE_PIPELINE_ID,
      profile: {
        theme_audience: expect.any(String) as string,
        editorial_style: expect.any(String) as string,
      },
    });
    expect(fake.getProductionProgress).toHaveBeenCalledWith(options, '9');
    expect(fake.sleep).toHaveBeenCalledWith(POLL_INTERVAL_MS);
    // Andamento repetido não vira linha nova.
    expect(lines).toEqual([
      'produção 9 pedida (pipeline example, site jardim)',
      formatProgress(queued),
      formatProgress(running),
      formatProgress(completed),
    ]);
  });

  it('produção parada mostra o motivo e é falha', async () => {
    const { outcome, lines } = await run(['jardim'], deps([running, stopped]));
    expect(lines.at(-1)).toBe(formatProgress(stopped));
    expect(outcome).toEqual({
      ok: false,
      message: 'a produção 9 parou sem entregar o artigo',
    });
  });

  it('produção que não termina no prazo é falha, sem esperar para sempre', async () => {
    const fake = deps([running]);
    const { outcome } = await run(['jardim'], fake);
    expect(fake.getProductionProgress).toHaveBeenCalledTimes(MAX_POLLS);
    expect(outcome).toEqual({
      ok: false,
      message: 'a produção 9 não terminou em 10 min; ela segue no motor',
    });
  });

  it('site inválido não chama o motor e mostra o uso', async () => {
    const fake = deps([completed]);
    const { outcome } = await run([], fake);
    expect(outcome).toMatchObject({
      ok: false,
      message: expect.stringContaining('uso:') as string,
    });
    expect(fake.produceArticle).not.toHaveBeenCalled();
  });

  it('sem endereço ou credencial, cita o nome da variável, não chama o motor', async () => {
    const fake = deps([completed]);
    const { outcome } = await run(['jardim'], fake, {
      GENERATOR_SERVICE_URL: undefined,
      GENERATOR_SERVICE_TOKEN: undefined,
    });
    expect(outcome).toEqual({
      ok: false,
      message: 'defina GENERATOR_SERVICE_URL e GENERATOR_SERVICE_TOKEN para chamar o motor',
    });
    expect(fake.produceArticle).not.toHaveBeenCalled();
  });

  it.each<[string, GeneratorFailure, string]>([
    [
      'motor fora do ar',
      { kind: 'unreachable', message: 'o motor não respondeu em http://generator:8080: x' },
      'o motor não respondeu (o motor não respondeu em http://generator:8080: x)',
    ],
    [
      'credencial recusada',
      { kind: 'unauthorized', message: 'o motor recusou a credencial do Backoffice (HTTP 401)' },
      'o motor recusou a credencial do Backoffice (HTTP 401)',
    ],
    [
      'fora do contrato',
      { kind: 'contract', message: 'o motor respondeu fora do contrato (HTTP 200)' },
      'o motor respondeu fora do contrato (HTTP 200)',
    ],
  ])('%s no pedido é falha com o motivo, sem consultar andamento', async (_, error, message) => {
    const fake = deps([completed], error);
    const { outcome, lines } = await run(['jardim'], fake);
    expect(outcome).toEqual({ ok: false, message });
    expect(lines).toEqual([]);
    expect(fake.getProductionProgress).not.toHaveBeenCalled();
  });

  it('falha na consulta de andamento é falha com o motivo', async () => {
    const fake = deps([running]);
    fake.getProductionProgress.mockImplementationOnce(() =>
      failure({
        kind: 'unauthorized',
        message: 'o motor recusou a credencial do Backoffice (HTTP 401)',
      }),
    );
    const { outcome } = await run(['jardim'], fake);
    expect(outcome).toEqual({
      ok: false,
      message: 'o motor recusou a credencial do Backoffice (HTTP 401)',
    });
  });

  it('nenhuma saída traz a credencial', async () => {
    const outputs = await Promise.all([
      run(['jardim'], deps([queued, running, completed])),
      run(['jardim'], deps([stopped])),
      run(['jardim'], deps([], { kind: 'unauthorized', message: 'recusada' })),
    ]);
    for (const { outcome, lines } of outputs) {
      expect(JSON.stringify(outcome)).not.toContain(TOKEN);
      expect(lines.join('\n')).not.toContain(TOKEN);
    }
  });
});
