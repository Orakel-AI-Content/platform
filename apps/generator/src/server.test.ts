import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  ErrorResponseSchema,
  HealthSchema,
  TestCallResponseSchema,
} from '@orakel/generator-contract';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FIXTURE_USAGE, fixtureText } from './llm/fixture.ts';
import { resolveModel } from './llm/model.ts';
import { createGeneratorServer, hasBearer, MAX_BODY_BYTES } from './server.ts';

const TOKEN = 'token-do-backoffice-para-o-motor-0001';

let server: Server;
let base: string;

beforeAll(async () => {
  server = createGeneratorServer(
    { GENERATOR_VERSION: '1.2.3', GENERATOR_SERVICE_TOKEN: TOKEN },
    resolveModel('fixture'),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('GET /health', () => {
  it('responde 200 no formato do contrato, sem credencial', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(HealthSchema.parse(await res.json())).toEqual({
      status: 'ok',
      version: '1.2.3',
      contractVersion: 1,
    });
  });
});

describe('demais rotas', () => {
  it.each([
    ['sem Authorization', undefined],
    ['com token errado', `Bearer ${TOKEN}x`],
    ['com outro esquema', `Basic ${TOKEN}`],
    ['com Bearer vazio', 'Bearer '],
  ])('responde 401 %s', async (_, authorization) => {
    const res = await fetch(`${base}/v1/qualquer`, {
      method: 'POST',
      headers: authorization === undefined ? {} : { authorization },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });

  it('exige credencial também em /health com outro método', async () => {
    const res = await fetch(`${base}/health`, { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('com credencial válida, rota inexistente responde 404 no formato do contrato', async () => {
    const res = await fetch(`${base}/v1/qualquer`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(404);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('not_found');
  });
});

describe('POST /v1/test-call', () => {
  /** O fetch real, guardado antes de a rede do processo ser bloqueada. */
  const realFetch = globalThis.fetch;
  const call = (body: string, authorization = `Bearer ${TOKEN}`) =>
    realFetch(`${base}/v1/test-call`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body,
    });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('em fixture, responde 200 no formato do contrato sem chamada de rede do motor', async () => {
    const blocked = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
    vi.stubGlobal('fetch', blocked);

    const res = await call(JSON.stringify({ prompt: 'diga oi' }));

    expect(res.status).toBe(200);
    expect(TestCallResponseSchema.parse(await res.json())).toEqual({
      text: fixtureText('diga oi'),
      model: 'fixture',
      usage: FIXTURE_USAGE,
    });
    expect(blocked).not.toHaveBeenCalled();
  });

  it('sem credencial, responde 401 sem chamar o modelo', async () => {
    const res = await call(JSON.stringify({ prompt: 'oi' }), 'Bearer errado');
    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });

  it.each([
    ['JSON inválido', '{prompt'],
    ['fora do schema', JSON.stringify({ texto: 'oi' })],
    ['prompt vazio', JSON.stringify({ prompt: '' })],
    ['corpo grande demais', JSON.stringify({ prompt: 'x'.repeat(MAX_BODY_BYTES) })],
  ])('com %s, responde 400 bad_request', async (_, body) => {
    const res = await call(body);
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('bad_request');
  });

  it('com GET, responde 404', async () => {
    const res = await realFetch(`${base}/v1/test-call`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(404);
  });
});

describe('POST /v1/test-call com o provedor sem responder', () => {
  it('responde 503 provider_unavailable antes dos 4 s do cliente', async () => {
    const hanging = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise<never>((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason as Error));
        }),
    });
    const slow = createGeneratorServer(
      { GENERATOR_VERSION: '1.2.3', GENERATOR_SERVICE_TOKEN: TOKEN },
      { id: 'anthropic:claude-haiku-5-5', provider: 'anthropic', languageModel: hanging },
    );
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
    const started = Date.now();
    try {
      const res = await fetch(
        `http://127.0.0.1:${(slow.address() as AddressInfo).port}/v1/test-call`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify({ prompt: 'oi' }),
        },
      );
      expect(res.status).toBe(503);
      expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('provider_unavailable');
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      await new Promise((resolve) => slow.close(resolve));
    }
  });
});

describe('hasBearer', () => {
  it('aceita só o token esperado, em qualquer tamanho', () => {
    expect(hasBearer(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(hasBearer('Bearer curto', TOKEN)).toBe(false);
    expect(hasBearer(`Bearer ${TOKEN}${TOKEN}`, TOKEN)).toBe(false);
    expect(hasBearer(TOKEN, TOKEN)).toBe(false);
    expect(hasBearer(undefined, TOKEN)).toBe(false);
  });
});
