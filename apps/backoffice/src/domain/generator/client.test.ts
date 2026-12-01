import { describe, expect, it, vi } from 'vitest';

import { GENERATOR_TIMEOUT_MS, TEST_CALL_PATH, testCall } from './client.ts';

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
