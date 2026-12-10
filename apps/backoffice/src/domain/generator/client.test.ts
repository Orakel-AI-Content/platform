import { describe, expect, it, vi } from 'vitest';

import type {
  SaveSettingsRequest,
  ProduceArticleRequest,
  RegenerateImageRequest,
  RunRecipeRequest,
} from '@orakel/generator-contract';

import {
  GENERATOR_IMAGE_TIMEOUT_MS,
  GENERATOR_RUN_TIMEOUT_MS,
  GENERATOR_TIMEOUT_MS,
  PRODUCTIONS_PATH,
  REGENERATE_IMAGE_PATH,
  RUN_RECIPE_PATH,
  TEST_CALL_PATH,
  getArticleCost,
  getContentResearch,
  getContentRuns,
  getProductionProgress,
  getRun,
  getSiteCost,
  getSettings,
  getSiteGenerations,
  produceArticle,
  regenerateImage,
  runRecipe,
  saveSettings,
  SETTINGS_PATH,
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

describe('testCall com a escolha de provedor e modelo', () => {
  const choice = { provider: 'anthropic', model: 'anthropic:claude-sonnet-5-5' } as const;
  const options = (doFetch: typeof fetch) => ({
    baseUrl: 'http://generator:8080',
    token: TOKEN,
    fetch: doFetch,
  });

  it('repassa o provedor e o modelo no corpo e devolve a resposta validada', async () => {
    const { doFetch } = client(json(200, ok));
    expect(await testCall(options(doFetch), 'Diga olá.', choice)).toEqual({ ok: true, value: ok });

    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL(`http://generator:8080${TEST_CALL_PATH}`));
    expect(JSON.parse(init?.body as string)).toEqual({ prompt: 'Diga olá.', ...choice });
  });

  it.each([
    [{ code: 'provider_not_available', message: 'Provedor indisponível: anthropic' }, null],
    [{ code: 'provider_rejected', message: 'recusou (401)', providerStatus: 401 }, 401],
    [{ code: 'provider_rejected', message: 'recusou (sem status)', providerStatus: null }, null],
    [{ code: 'provider_timeout', message: 'O provedor não respondeu em 3 s' }, null],
  ])('a falha %j volta tipada, com a razão e o status do provedor', async (error, status) => {
    const { doFetch } = client(json(503, { error }));
    expect(await testCall(options(doFetch), 'Diga olá.', choice)).toEqual({
      ok: false,
      error: {
        kind: 'provider',
        message: `o teste da escolha falhou com ${error.code} (HTTP 503): ${error.message}`,
        reason: error.code,
        providerStatus: status,
      },
    });
  });

  it('modelo fora do catálogo segue como erro do motor (bad_request)', async () => {
    const body = {
      error: { code: 'bad_request', message: 'Modelo fora do catálogo de anthropic' },
    };
    const { doFetch } = client(json(400, body));
    expect(await testCall(options(doFetch), 'Diga olá.', choice)).toMatchObject({
      ok: false,
      error: { kind: 'generator' },
    });
  });

  it('recusa sem o status do provedor está fora do contrato', async () => {
    const body = { error: { code: 'provider_rejected', message: 'recusou' } };
    const { doFetch } = client(json(503, body));
    expect(await testCall(options(doFetch), 'Diga olá.', choice)).toMatchObject({
      ok: false,
      error: { kind: 'contract' },
    });
  });

  it('escolha fora do contrato é erro de programação, não chega ao motor', async () => {
    const { doFetch } = client(json(200, ok));
    const invalid = { provider: 'anthropic', model: '' } as const;
    await expect(testCall(options(doFetch), 'Diga olá.', invalid)).rejects.toThrow();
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
  const articleCost = {
    siteId: 'jardim',
    contentId: 7,
    productions: [
      {
        productionId: '9',
        status: 'stopped',
        requestedAt: '2026-11-30T12:00:00.000Z',
        stages: [
          {
            stageId: 'brief',
            attempts: 2,
            knownCostUsd: 0.01,
            runCount: 2,
            unknownCostRunCount: 1,
          },
        ],
        knownCostUsd: 0.01,
        runCount: 2,
        unknownCostRunCount: 1,
      },
    ],
    knownCostUsd: 0.01,
    runCount: 2,
    unknownCostRunCount: 1,
  };
  const contentResearch = {
    siteId: 'jardim',
    contentId: 7,
    sources: [{ title: 'Página', url: 'https://exemplo.com/pagina' }],
    suggestions: [{ kind: 'tag', name: 'Compostagem' }],
  };
  const siteGenerations = {
    siteId: 'jardim',
    from: '2026-11-01',
    to: '2026-11-30',
    generations: [
      {
        kind: 'recipe_run',
        runId: '42',
        recipe: { id: 'example', version: 1 },
        outcome: { status: 'succeeded' },
        costUsd: null,
        startedAt: '2026-11-30T12:00:00.000Z',
      },
    ],
    groups: [
      {
        group: { kind: 'recipe', recipeId: 'example' },
        knownCostUsd: 0,
        runCount: 1,
        unknownCostRunCount: 1,
      },
    ],
    knownCostUsd: 0,
    runCount: 1,
    unknownCostRunCount: 1,
  };
  const progress = {
    status: 'running',
    productionId: '9',
    siteId: 'jardim',
    pipelineId: 'example',
    stages: ['brief', 'published', 'intro'],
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
    [
      'getArticleCost',
      (o) => getArticleCost(o, 'jardim', 7),
      '/v1/sites/jardim/contents/7/cost',
      articleCost,
    ],
    [
      'getContentResearch',
      (o) => getContentResearch(o, 'jardim', 7),
      '/v1/sites/jardim/contents/7/research',
      contentResearch,
    ],
    [
      'getSiteGenerations',
      (o) => getSiteGenerations(o, 'jardim', { from: '2026-11-01', to: '2026-11-30' }),
      '/v1/sites/jardim/generations?from=2026-11-01&to=2026-11-30',
      siteGenerations,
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
        json(200, { ...(body as object), runCount: -1, id: '', productionId: '', contentId: 0 }),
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

  it('custo desconhecido de uma geração assistida segue nulo, não vira zero', async () => {
    const options = queryClient(json(200, siteGenerations)).options;
    const result = await getSiteGenerations(options, 'jardim', {
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(result.ok && result.value.generations[0]).toMatchObject({ costUsd: null });
  });

  it.each([
    ['custo do artigo', { ...articleCost, knownCostUsd: 0.02 }],
    ['gerações do site', { ...siteGenerations, runCount: 2 }],
  ])('%s com total diferente da soma dos itens vira contract', async (name, body) => {
    const options = queryClient(json(200, body)).options;
    const result =
      name === 'custo do artigo'
        ? await getArticleCost(options, 'jardim', 7)
        : await getSiteGenerations(options, 'jardim', { from: '2026-11-01', to: '2026-11-30' });
    expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
  });

  it('codifica os segmentos do caminho das consultas novas', async () => {
    const { doFetch, options } = queryClient(json(200, { ...articleCost, siteId: 'a/b ç' }));
    await getArticleCost(options, 'a/b ç', 7);
    const generations = queryClient(json(200, { ...siteGenerations, siteId: 'a/b ç' }));
    await getSiteGenerations(generations.options, 'a/b ç', {
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect((doFetch.mock.calls[0]?.[0] as URL).href).toBe(
      'http://generator:8080/v1/sites/a%2Fb%20%C3%A7/contents/7/cost',
    );
    expect((generations.doFetch.mock.calls[0]?.[0] as URL).href).toBe(
      'http://generator:8080/v1/sites/a%2Fb%20%C3%A7/generations?from=2026-11-01&to=2026-11-30',
    );
  });

  it('fonte sem endereço ou sugestão de tipo desconhecido vira contract', async () => {
    for (const body of [
      { ...contentResearch, sources: [{ title: 'Página', url: '' }] },
      { ...contentResearch, suggestions: [{ kind: 'series', name: 'Série' }] },
    ]) {
      const result = await getContentResearch(queryClient(json(200, body)).options, 'jardim', 7);
      expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
    }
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
      'custo de conteúdo não positivo',
      (o: GeneratorClientOptions) => getArticleCost(o, 'jardim', 0),
    ],
    ['custo de site vazio', (o: GeneratorClientOptions) => getArticleCost(o, '', 7)],
    [
      'fontes de conteúdo não positivo',
      (o: GeneratorClientOptions) => getContentResearch(o, 'jardim', 0),
    ],
    ['fontes de site vazio', (o: GeneratorClientOptions) => getContentResearch(o, '', 7)],
    [
      'gerações com data fora do formato',
      (o: GeneratorClientOptions) =>
        getSiteGenerations(o, 'jardim', { from: '2026-11-01', to: '30/11/2026' }),
    ],
    [
      'gerações com início depois do fim',
      (o: GeneratorClientOptions) =>
        getSiteGenerations(o, 'jardim', { from: '2026-12-01', to: '2026-11-30' }),
    ],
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

  it('perfil sem as seções do pipeline vira missing_sections, com a lista', async () => {
    const result = await produceClient(
      json(422, {
        error: {
          code: 'missing_profile_sections',
          message: 'O perfil não tem as seções exigidas pelo pipeline',
          missingSections: ['theme_audience', 'visual_style'],
        },
      }),
    ).call();
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'missing_sections', missingSections: ['theme_audience', 'visual_style'] },
    });
  });

  it('pedido inválido é erro de programação, não chega ao motor', async () => {
    const doFetch = vi.fn<typeof fetch>();
    const options = { baseUrl: 'http://generator:8080', token: TOKEN, fetch: doFetch };
    await expect(produceArticle(options, { ...request, brief: '   ' })).rejects.toThrow();
    expect(doFetch).not.toHaveBeenCalled();
  });
});

describe('regenerateImage', () => {
  const request: RegenerateImageRequest = {
    source: { siteId: 'jardim', contentId: 7 },
    profile: { theme_audience: 'Jardinagem.', visual_style: 'Fotos claras.' },
    title: 'Como podar roseiras',
    currentAlt: 'Roseira recém-podada',
    comment: 'Mostre a tesoura em primeiro plano.',
  };
  const done = {
    uploadKey: 'uploads/jardim/3f0e8a52-6f0b-4c53-9a44-2f8f4b0a1c11.png',
    alt: 'Tesoura de poda cortando um galho',
  };

  function imageClient(response: Response | Error, timeoutMs?: number) {
    const doFetch = vi.fn<typeof fetch>(() =>
      response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
    );
    const options = { baseUrl: 'http://generator:8080', token: TOKEN, fetch: doFetch, timeoutMs };
    return {
      doFetch,
      call: (body: RegenerateImageRequest = request) => regenerateImage(options, body),
    };
  }

  it('envia o pedido com a credencial e devolve a chave e o texto alternativo validados', async () => {
    const { doFetch, call } = imageClient(json(200, done));
    expect(await call()).toEqual({ ok: true, value: done });

    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL(`http://generator:8080${REGENERATE_IMAGE_PATH}`));
    expect(REGENERATE_IMAGE_PATH).toBe('/v1/regenerate-image');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init?.body as string)).toEqual(request);
    expect(init?.body).not.toContain(TOKEN);
  });

  it('o prazo é próprio e maior que o de executar receita', async () => {
    expect(GENERATOR_IMAGE_TIMEOUT_MS).toBe(130_000);
    expect(GENERATOR_IMAGE_TIMEOUT_MS).toBeGreaterThan(GENERATOR_RUN_TIMEOUT_MS);

    const spy = vi.spyOn(AbortSignal, 'timeout');
    await imageClient(json(200, done)).call();
    expect(spy.mock.calls).toEqual([[GENERATOR_IMAGE_TIMEOUT_MS]]);
    spy.mockRestore();
  });

  it.each([
    ['sem a chave', json(200, { alt: done.alt })],
    ['chave vazia', json(200, { ...done, uploadKey: '' })],
    ['texto alternativo vazio', json(200, { ...done, alt: '  ' })],
    ['200 que não é JSON', new Response('<html>', { status: 200 })],
    ['erro fora do contrato', json(500, { message: 'oops' })],
  ])('%s vira falha de contrato, sem repassar o corpo', async (_, response) => {
    const result = await imageClient(response).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
  });

  it('seção ausente vira falha própria, com a lista', async () => {
    const body = {
      error: {
        code: 'missing_profile_sections',
        message: 'texto qualquer',
        missingSections: ['visual_style'],
      },
    };
    expect(await imageClient(json(422, body)).call()).toEqual({
      ok: false,
      error: {
        kind: 'missing_sections',
        message: 'o perfil não tem as seções exigidas pela receita (HTTP 422): visual_style',
        missingSections: ['visual_style'],
      },
    });
  });

  it.each(['provider_unavailable', 'bad_request', 'internal'])(
    'erro comum %s vira falha do motor, com o código',
    async (code) => {
      const result = await imageClient(json(503, { error: { code, message: 'falhou' } })).call();
      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'generator',
          message: `o motor respondeu com erro ${code} (HTTP 503): falhou`,
        },
      });
    },
  );

  it('credencial recusada vira unauthorized sem mostrar o valor', async () => {
    const result = await imageClient(new Response(null, { status: 401 })).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('prazo esgotado vira motor inalcançável, citando o prazo da imagem', async () => {
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const result = await imageClient(timeout).call();
    expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
    expect(result.ok ? '' : result.error.message).toContain('sem resposta em 130 s');
  });

  it('pedido inválido é erro de programação, não chega ao motor', async () => {
    const { doFetch, call } = imageClient(json(200, done));
    await expect(call({ ...request, comment: '   ' })).rejects.toThrow();
    expect(doFetch).not.toHaveBeenCalled();
  });
});

describe('configuração do provedor de IA', () => {
  const settings = {
    current: {
      origin: 'saved',
      provider: 'anthropic',
      defaultModel: 'anthropic:claude-sonnet-5-5',
      recipeModels: { 'article-write': 'anthropic:claude-haiku-5-5' },
      image: { origin: 'installation', provider: 'fixture', model: 'fixture' },
      savedBy: 'admin@exemplo.com',
      savedAt: '2026-12-08T12:00:00.000Z',
    },
    providers: [
      {
        id: 'anthropic',
        available: true,
        models: [
          {
            id: 'anthropic:claude-haiku-5-5',
            price: { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
          },
          { id: 'anthropic:claude-sonnet-5-5', price: null },
        ],
      },
      { id: 'openai', available: false, models: [] },
      { id: 'openrouter', available: false, models: [] },
    ],
    imageProviders: [
      { id: 'openrouter', available: false, models: [] },
      { id: 'google', available: false, models: [] },
    ],
  };
  const request: SaveSettingsRequest = {
    provider: 'anthropic',
    defaultModel: 'anthropic:claude-sonnet-5-5',
    recipeModels: { 'article-write': 'anthropic:claude-haiku-5-5' },
    savedBy: 'admin@exemplo.com',
  };

  function settingsClient(response: Response | Error) {
    const doFetch = vi.fn<typeof fetch>(() =>
      response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
    );
    return { doFetch, options: { baseUrl: 'http://generator:8080', token: TOKEN, fetch: doFetch } };
  }

  const calls: [string, (options: GeneratorClientOptions) => Promise<GeneratorResult<unknown>>][] =
    [
      ['getSettings', (o) => getSettings(o)],
      ['saveSettings', (o) => saveSettings(o, request)],
    ];

  it('getSettings faz GET sem corpo, com a credencial só no cabeçalho', async () => {
    const { doFetch, options } = settingsClient(json(200, settings));
    expect(await getSettings(options)).toEqual({ ok: true, value: settings });

    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL(`http://generator:8080${SETTINGS_PATH}`));
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('saveSettings faz PUT com a escolha e quem salvou, e devolve a configuração nova', async () => {
    const { doFetch, options } = settingsClient(json(200, settings));
    expect(await saveSettings(options, request)).toEqual({ ok: true, value: settings });

    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL(`http://generator:8080${SETTINGS_PATH}`));
    expect(init?.method).toBe('PUT');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init?.body as string)).toEqual(request);
  });

  it('saveSettings manda a escolha de imagem quando ela vem no pedido', async () => {
    const withImage: SaveSettingsRequest = {
      ...request,
      image: { provider: 'openrouter', model: 'openrouter:google/gemini-nano-banana-2.1' },
    };
    const { doFetch, options } = settingsClient(json(200, settings));
    expect(await saveSettings(options, withImage)).toEqual({ ok: true, value: settings });
    const [, init] = doFetch.mock.calls[0] ?? [];
    expect(JSON.parse(init?.body as string)).toEqual(withImage);
  });

  it('saveSettings recusa pedido fora do contrato antes de chamar o motor', async () => {
    const { doFetch, options } = settingsClient(json(200, settings));
    await expect(saveSettings(options, { ...request, savedBy: 'sem-arroba' })).rejects.toThrow();
    expect(doFetch).not.toHaveBeenCalled();
  });

  describe.each(calls)('%s', (_, call) => {
    it('usa o prazo curto da chamada de teste', async () => {
      const spy = vi.spyOn(AbortSignal, 'timeout');
      await call(settingsClient(json(200, settings)).options);
      expect(spy.mock.calls).toEqual([[GENERATOR_TIMEOUT_MS]]);
      spy.mockRestore();
    });

    it.each([
      ['200 sem um dos provedores', json(200, { ...settings, providers: [] })],
      ['200 sem os provedores de imagem', json(200, { ...settings, imageProviders: undefined })],
      [
        '200 sem a escolha de imagem em vigor',
        json(200, { ...settings, current: { ...settings.current, image: undefined } }),
      ],
      [
        '200 com configuração salva sem autor',
        json(200, { ...settings, current: { ...settings.current, savedBy: undefined } }),
      ],
      ['200 que não é JSON', new Response('<html>', { status: 200 })],
      ['erro fora do contrato', json(500, { message: 'oops' })],
    ])('%s vira contract', async (_name, response) => {
      const result = await call(settingsClient(response).options);
      expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
    });

    it('rede recusada vira unreachable, sem a credencial', async () => {
      const result = await call(settingsClient(new TypeError('fetch failed')).options);
      expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    });

    it('credencial recusada vira unauthorized', async () => {
      const result = await call(settingsClient(new Response(null, { status: 401 })).options);
      expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
    });

    it.each(['bad_request', 'internal'])(
      'erro %s do contrato vira falha do motor, com o código',
      async (code) => {
        const result = await call(
          settingsClient(json(400, { error: { code, message: 'Provedor indisponível: openai' } }))
            .options,
        );
        expect(result).toEqual({
          ok: false,
          error: {
            kind: 'generator',
            message: `o motor respondeu com erro ${code} (HTTP 400): Provedor indisponível: openai`,
          },
        });
      },
    );
  });
});
