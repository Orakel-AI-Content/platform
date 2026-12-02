import { describe, expect, it, vi } from 'vitest';

import type { ProduceArticleRequest, RunRecipeRequest } from '@orakel/generator-contract';

import {
  GENERATOR_RUN_TIMEOUT_MS,
  GENERATOR_TIMEOUT_MS,
  PRODUCTIONS_PATH,
  RUN_RECIPE_PATH,
  TEST_CALL_PATH,
  getContentRuns,
  getProductionProgress,
  getRun,
  getSiteCost,
  produceArticle,
  runRecipe,
  testCall,
  type GeneratorClientOptions,
  type GeneratorResult,
} from './client.ts';

const TOKEN = 't'.repeat(32);
const ok = { text: 'Olá.', model: 'fixture', usage: { inputTokens: 3, outputTokens: 1 } };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function client(response: Response | Error) {
  const doFetch = vi.fn<typeof fetch>(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
  return {
    doFetch,
    call: (prompt = 'Diga olá.') =>
      testCall({ baseUrl: 'http://generator:8080', token: TOKEN, fetch: doFetch }, prompt),
  };
}

describe('testCall', () => {
  it('envia o prompt com a credencial do Backoffice e devolve a resposta validada', async () => {
    const { doFetch, call } = client(json(200, ok));
    expect(await call('  Diga olá.  ')).toEqual({ ok: true, value: ok });

    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL(`http://generator:8080${TEST_CALL_PATH}`));
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init?.body as string)).toEqual({ prompt: 'Diga olá.' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('resposta 200 fora do contrato vira falha, sem repassar o corpo', async () => {
    const result = await client(json(200, { text: 'Olá.', usage: {} })).call();
    expect(result).toEqual({
      ok: false,
      error: { kind: 'contract', message: 'o motor respondeu fora do contrato (HTTP 200)' },
    });
  });

  it('corpo que não é JSON vira falha de contrato', async () => {
    const result = await client(new Response('<html>', { status: 200 })).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
  });

  it.each([
    ['401 sem corpo', new Response(null, { status: 401 })],
    ['código unauthorized', json(403, { error: { code: 'unauthorized', message: 'não' } })],
  ])('credencial recusada (%s) não mostra o valor', async (_, response) => {
    const result = await client(response).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('erro do contrato vira falha do motor, com o código', async () => {
    const body = { error: { code: 'provider_unavailable', message: 'provedor fora do ar' } };
    expect(await client(json(503, body)).call()).toEqual({
      ok: false,
      error: {
        kind: 'generator',
        message: 'o motor respondeu com erro provider_unavailable (HTTP 503): provedor fora do ar',
      },
    });
  });

  it('erro fora do contrato vira falha de contrato', async () => {
    const result = await client(json(500, { message: 'oops' })).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
  });

  it('rede recusada vira motor inalcançável', async () => {
    const result = await client(new TypeError('fetch failed')).call();
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'unreachable',
        message: 'o motor não respondeu em http://generator:8080: fetch failed',
      },
    });
  });

  it('prazo esgotado vira motor inalcançável, citando o prazo', async () => {
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const result = await client(timeout).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
    expect(result.ok ? '' : result.error.message).toContain('sem resposta em 4 s');
  });

  it('o prazo padrão é de 4 s, para o comando caber em 5 s', () => {
    expect(GENERATOR_TIMEOUT_MS).toBe(4000);
  });

  it('prompt vazio é erro de programação, não chega ao motor', async () => {
    const { doFetch, call } = client(json(200, ok));
    await expect(call('   ')).rejects.toThrow();
    expect(doFetch).not.toHaveBeenCalled();
  });
});

describe('runRecipe', () => {
  const generate: RunRecipeRequest = {
    mode: 'generate',
    recipeId: 'example',
    profile: { theme_audience: 'Jardinagem para iniciantes.' },
    extraInstructions: 'Tom leve.',
  };
  const adjust: RunRecipeRequest = {
    ...generate,
    mode: 'adjust',
    currentOutput: { text: 'Plante em setembro.' },
    comment: 'Mais curto.',
    summary: '',
  };
  const done = {
    output: { text: 'Plante na primavera.' },
    recipe: { id: 'example', version: 1 },
    model: 'fixture',
    usage: { inputTokens: 10, outputTokens: 4 },
    summary: 'Encurtado.',
  };

  function recipeClient(response: Response | Error, timeoutMs?: number) {
    const doFetch = vi.fn<typeof fetch>(() =>
      response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
    );
    const options = { baseUrl: 'http://generator:8080', token: TOKEN, fetch: doFetch, timeoutMs };
    return { doFetch, call: (request: RunRecipeRequest = generate) => runRecipe(options, request) };
  }

  it.each([
    ['geração', generate],
    ['ajuste', adjust],
  ])('%s: envia o pedido com a credencial e devolve a resposta validada', async (_, request) => {
    const { doFetch, call } = recipeClient(json(200, done));
    expect(await call(request)).toEqual({ ok: true, value: done });

    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL(`http://generator:8080${RUN_RECIPE_PATH}`));
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init?.body as string)).toEqual(request);
    expect(init?.body).not.toContain(TOKEN);
  });

  it('a rota é /v1/run-recipe', () => {
    expect(RUN_RECIPE_PATH).toBe('/v1/run-recipe');
  });

  it('o prazo de geração é próprio e maior que o da chamada de teste', async () => {
    expect(GENERATOR_RUN_TIMEOUT_MS).toBe(90_000);
    expect(GENERATOR_RUN_TIMEOUT_MS).toBeGreaterThan(GENERATOR_TIMEOUT_MS);

    const spy = vi.spyOn(AbortSignal, 'timeout');
    await recipeClient(json(200, done)).call();
    await client(json(200, ok)).call();
    expect(spy.mock.calls).toEqual([[GENERATOR_RUN_TIMEOUT_MS], [GENERATOR_TIMEOUT_MS]]);
    spy.mockRestore();
  });

  it('seção ausente vira falha própria, com a lista decidida pelo código', async () => {
    const body = {
      error: {
        code: 'missing_profile_sections',
        message: 'texto qualquer',
        missingSections: ['editorial_style', 'fact_sheet'],
      },
    };
    expect(await recipeClient(json(422, body)).call()).toEqual({
      ok: false,
      error: {
        kind: 'missing_sections',
        message:
          'o perfil não tem as seções exigidas pela receita (HTTP 422): editorial_style, fact_sheet',
        missingSections: ['editorial_style', 'fact_sheet'],
      },
    });
  });

  it('seção ausente com id desconhecido vira falha de contrato', async () => {
    const body = {
      error: { code: 'missing_profile_sections', message: 'x', missingSections: ['outra'] },
    };
    const result = await recipeClient(json(422, body)).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
  });

  it.each(['not_found', 'provider_unavailable', 'bad_request', 'internal'])(
    'erro comum %s vira falha do motor, com o código',
    async (code) => {
      const result = await recipeClient(json(503, { error: { code, message: 'falhou' } })).call();
      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'generator',
          message: `o motor respondeu com erro ${code} (HTTP 503): falhou`,
        },
      });
    },
  );

  it.each([
    ['401 sem corpo', new Response(null, { status: 401 })],
    ['código unauthorized', json(403, { error: { code: 'unauthorized', message: 'não' } })],
  ])('credencial recusada (%s) vira unauthorized sem mostrar o valor', async (_, response) => {
    const result = await recipeClient(response).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it.each([
    ['200 fora do contrato', json(200, { ...done, recipe: { id: 'example' } })],
    ['200 que não é JSON', new Response('<html>', { status: 200 })],
    ['erro fora do contrato', json(500, { message: 'oops' })],
  ])('%s vira falha de contrato', async (_, response) => {
    const result = await recipeClient(response).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
  });

  it('rede recusada vira motor inalcançável, sem a credencial', async () => {
    const result = await recipeClient(new TypeError('fetch failed')).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('prazo esgotado vira motor inalcançável, citando o prazo de geração', async () => {
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const result = await recipeClient(timeout).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
    expect(result.ok ? '' : result.error.message).toContain('sem resposta em 90 s');
  });

  it('pedido inválido é erro de programação, não chega ao motor', async () => {
    const { doFetch, call } = recipeClient(json(200, done));
    const invalid = { ...adjust, comment: '   ' };
    await expect(call(invalid)).rejects.toThrow();
    expect(doFetch).not.toHaveBeenCalled();
  });
});

describe('consultas de execuções e de custo', () => {
  const run = {
    id: '42',
    source: { siteId: 'jardim', contentId: 7 },
    recipe: { id: 'example', version: 1 },
    inputs: { mode: 'generate', profile: { theme_audience: 'Jardinagem.' } },
    model: 'fixture',
    usage: { inputTokens: 10, outputTokens: 4 },
    costUsd: null,
    durationMs: 1200,
    startedAt: '2026-11-30T12:00:00.000Z',
    outcome: { status: 'succeeded' },
  };
  const contentRuns = {
    siteId: 'jardim',
    contentId: 7,
    runs: [run],
    knownCostUsd: 0,
    runCount: 1,
    unknownCostRunCount: 1,
  };
  const siteCost = {
    siteId: 'jardim',
    from: '2026-11-01',
    to: '2026-11-30',
    knownCostUsd: 0.0123,
    runCount: 3,
    unknownCostRunCount: 1,
  };
  const progress = {
    status: 'running',
    productionId: '9',
    siteId: 'jardim',
    pipelineId: 'example',
    completedStages: ['brief'],
    currentStage: 'published',
    contentId: null,
  };

  type Query = (options: GeneratorClientOptions) => Promise<GeneratorResult<unknown>>;
  const queries: [string, Query, string, unknown][] = [
    ['getRun', (o) => getRun(o, '42'), '/v1/runs/42', run],
    [
      'getContentRuns',
      (o) => getContentRuns(o, 'jardim', 7),
      '/v1/sites/jardim/contents/7/runs',
      contentRuns,
    ],
    [
      'getSiteCost',
      (o) => getSiteCost(o, 'jardim', { from: '2026-11-01', to: '2026-11-30' }),
      '/v1/sites/jardim/cost?from=2026-11-01&to=2026-11-30',
      siteCost,
    ],
    ['getProductionProgress', (o) => getProductionProgress(o, '9'), '/v1/productions/9', progress],
  ];

  function queryClient(response: Response | Error) {
    const doFetch = vi.fn<typeof fetch>(() =>
      response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
    );
    return { doFetch, options: { baseUrl: 'http://generator:8080', token: TOKEN, fetch: doFetch } };
  }

  describe.each(queries)('%s', (_, query, path, body) => {
    it('faz GET com a credencial só no cabeçalho e devolve a resposta validada', async () => {
      const { doFetch, options } = queryClient(json(200, body));
      expect(await query(options)).toEqual({ ok: true, value: body });

      const [url, init] = doFetch.mock.calls[0] ?? [];
      expect(url).toEqual(new URL(`http://generator:8080${path}`));
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeUndefined();
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect((url as URL).href).not.toContain(TOKEN);
    });

    it('usa o prazo curto da chamada de teste', async () => {
      const spy = vi.spyOn(AbortSignal, 'timeout');
      await query(queryClient(json(200, body)).options);
      expect(spy.mock.calls).toEqual([[GENERATOR_TIMEOUT_MS]]);
      spy.mockRestore();
    });

    it.each([
      ['rede recusada', new TypeError('fetch failed')],
      ['prazo esgotado', new DOMException('aborted due to timeout', 'TimeoutError')],
    ])('%s vira unreachable, sem a credencial', async (_, error) => {
      const result = await query(queryClient(error).options);
      expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    });

    it.each([
      ['401 sem corpo', new Response(null, { status: 401 })],
      ['código unauthorized', json(403, { error: { code: 'unauthorized', message: 'não' } })],
    ])('credencial recusada (%s) vira unauthorized', async (_, response) => {
      const result = await query(queryClient(response).options);
      expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    });

    it.each([
      [
        '200 fora do contrato',
        json(200, { ...(body as object), runCount: -1, id: '', productionId: '' }),
      ],
      ['200 que não é JSON', new Response('<html>', { status: 200 })],
      ['erro fora do contrato', json(500, { message: 'oops' })],
    ])('%s vira contract', async (_, response) => {
      const result = await query(queryClient(response).options);
      expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
    });

    it.each(['not_found', 'bad_request', 'internal'])(
      'erro %s do contrato vira falha do motor, com o código',
      async (code) => {
        const result = await query(
          queryClient(json(404, { error: { code, message: 'x' } })).options,
        );
        expect(result).toEqual({
          ok: false,
          error: { kind: 'generator', message: `o motor respondeu com erro ${code} (HTTP 404): x` },
        });
      },
    );
  });

  it('custo desconhecido segue nulo, não vira zero', async () => {
    const result = await getRun(queryClient(json(200, run)).options, '42');
    expect(result.ok && result.value.costUsd).toBeNull();
  });

  it('codifica os segmentos do caminho', async () => {
    const { doFetch, options } = queryClient(json(200, { ...siteCost, siteId: 'a/b ç' }));
    await getSiteCost(options, 'a/b ç', { from: '2026-11-01', to: '2026-11-30' });
    const [url] = doFetch.mock.calls[0] ?? [];
    expect((url as URL).href).toBe(
      'http://generator:8080/v1/sites/a%2Fb%20%C3%A7/cost?from=2026-11-01&to=2026-11-30',
    );
  });

  it.each([
    ['id vazio', (o: GeneratorClientOptions) => getRun(o, '')],
    ['produção sem id', (o: GeneratorClientOptions) => getProductionProgress(o, '')],
    ['conteúdo não positivo', (o: GeneratorClientOptions) => getContentRuns(o, 'jardim', 0)],
    [
      'data fora do formato',
      (o: GeneratorClientOptions) =>
        getSiteCost(o, 'jardim', { from: '1/11/2026', to: '2026-11-30' }),
    ],
    [
      'início depois do fim',
      (o: GeneratorClientOptions) =>
        getSiteCost(o, 'jardim', { from: '2026-12-01', to: '2026-11-30' }),
    ],
  ])('%s é erro de programação, não chega ao motor', async (_, query) => {
    const { doFetch, options } = queryClient(json(200, {}));
    await expect(query(options)).rejects.toThrow();
    expect(doFetch).not.toHaveBeenCalled();
  });
});

describe('produceArticle', () => {
  const request: ProduceArticleRequest = {
    siteId: 'jardim',
    pipelineId: 'example',
    brief: '  Como podar roseiras.  ',
    profile: { theme_audience: 'Jardinagem.', editorial_style: 'Direto.' },
  };

  function produceClient(response: Response | Error) {
    const doFetch = vi.fn<typeof fetch>(() =>
      response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
    );
    const options = { baseUrl: 'http://generator:8080', token: TOKEN, fetch: doFetch };
    return { doFetch, call: () => produceArticle(options, request) };
  }

  it('faz POST do pedido validado, com a credencial só no cabeçalho, e devolve o id', async () => {
    const { doFetch, call } = produceClient(json(200, { productionId: '9' }));
    expect(await call()).toEqual({ ok: true, value: { productionId: '9' } });

    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL(`http://generator:8080${PRODUCTIONS_PATH}`));
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init?.body as string)).toEqual({ ...request, brief: 'Como podar roseiras.' });
    expect((url as URL).href).not.toContain(TOKEN);
  });

  it('a rota é /v1/productions e o prazo é o curto: o motor responde sem esperar etapas', async () => {
    expect(PRODUCTIONS_PATH).toBe('/v1/productions');
    const spy = vi.spyOn(AbortSignal, 'timeout');
    await produceClient(json(200, { productionId: '9' })).call();
    expect(spy.mock.calls).toEqual([[GENERATOR_TIMEOUT_MS]]);
    spy.mockRestore();
  });

  it.each([
    ['rede recusada', new TypeError('fetch failed')],
    ['prazo esgotado', new DOMException('aborted due to timeout', 'TimeoutError')],
  ])('%s vira unreachable, sem a credencial', async (_, error) => {
    const result = await produceClient(error).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it.each([
    ['401 sem corpo', new Response(null, { status: 401 })],
    ['código unauthorized', json(403, { error: { code: 'unauthorized', message: 'não' } })],
  ])('credencial recusada (%s) vira unauthorized', async (_, response) => {
    const result = await produceClient(response).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it.each([
    ['200 sem o id', json(200, { id: '9' })],
    ['id vazio', json(200, { productionId: '' })],
    ['erro fora do contrato', json(500, { message: 'oops' })],
  ])('%s vira contract', async (_, response) => {
    const result = await produceClient(response).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
  });

  it('pipeline desconhecido volta como falha do motor, com o código', async () => {
    const body = { error: { code: 'bad_request', message: 'Pipeline desconhecido: x' } };
    expect(await produceClient(json(400, body)).call()).toEqual({
      ok: false,
      error: {
        kind: 'generator',
        message: 'o motor respondeu com erro bad_request (HTTP 400): Pipeline desconhecido: x',
      },
    });
  });

  it('pedido inválido é erro de programação, não chega ao motor', async () => {
    const doFetch = vi.fn<typeof fetch>();
    const options = { baseUrl: 'http://generator:8080', token: TOKEN, fetch: doFetch };
    await expect(produceArticle(options, { ...request, brief: '   ' })).rejects.toThrow();
    expect(doFetch).not.toHaveBeenCalled();
  });
});
