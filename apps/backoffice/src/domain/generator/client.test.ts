import { describe, expect, it, vi } from 'vitest';

import type { RunRecipeRequest } from '@orakel/generator-contract';

import {
  GENERATOR_RUN_TIMEOUT_MS,
  GENERATOR_TIMEOUT_MS,
  RUN_RECIPE_PATH,
  TEST_CALL_PATH,
  runRecipe,
  testCall,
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
