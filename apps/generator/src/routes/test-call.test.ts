import { Writable } from 'node:stream';
import { TestCallResponseSchema } from '@orakel/generator-contract';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_USAGE, fixtureText } from '../llm/fixture.ts';
import { resolveModel, type ResolvedModel } from '../llm/model.ts';
import { PROVIDER_TIMEOUT_MS, testCall } from './test-call.ts';

const API_KEY = 'sk-ant-chave-que-nunca-pode-vazar';
/** GENERATOR_TIMEOUT_MS de apps/backoffice/src/domain/generator/client.ts (app não importa app). */
const GENERATOR_CLIENT_TIMEOUT_MS = 4000;

/** Logger que guarda tudo o que escreve, para conferir que a chave não aparece. */
function captureLogger() {
  let output = '';
  const stream = new Writable({
    write(chunk: Buffer, _, done) {
      output += chunk.toString();
      done();
    },
  });
  return { logger: pino({ level: 'trace' }, stream), output: () => output };
}

function anthropicLike(doGenerate: MockLanguageModelV4['doGenerate']): ResolvedModel {
  return {
    id: 'anthropic:claude-haiku-5-5',
    provider: 'anthropic',
    languageModel: new MockLanguageModelV4({
      provider: 'anthropic.messages',
      modelId: 'claude-haiku-5-5',
      doGenerate,
    }),
  };
}

const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));

beforeEach(() => {
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('testCall', () => {
  it('em fixture, devolve texto, modelo e uso do contrato sem chamada de rede', async () => {
    const result = await testCall(resolveModel('fixture'), { prompt: 'diga oi' });

    expect(result).toEqual({
      ok: true,
      value: { text: fixtureText('diga oi'), model: 'fixture', usage: FIXTURE_USAGE },
    });
    if (result.ok) expect(TestCallResponseSchema.safeParse(result.value).success).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('devolve o modelo que respondeu, com o prefixo do provedor', async () => {
    const model = anthropicLike(() =>
      Promise.resolve({
        content: [{ type: 'text', text: 'oi' }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        response: { modelId: 'claude-haiku-5-5-20261001' },
        warnings: [],
      }),
    );
    const result = await testCall(model, { prompt: 'diga oi' });
    expect(result).toEqual({
      ok: true,
      value: {
        text: 'oi',
        model: 'anthropic:claude-haiku-5-5-20261001',
        usage: { inputTokens: 3, outputTokens: 1 },
      },
    });
  });

  it.each([[undefined], [{}], [{ prompt: '   ' }], [{ prompt: 'x'.repeat(4001) }]])(
    'corpo fora do contrato (%j) vira bad_request sem chamar o modelo',
    async (body) => {
      const doGenerate = vi.fn();
      const result = await testCall(anthropicLike(doGenerate), body);
      expect(result).toMatchObject({ ok: false, code: 'bad_request' });
      expect(doGenerate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['chave inválida', 401],
    ['limite', 429],
    ['provedor fora do ar', 529],
  ])(
    '%s vira provider_unavailable numa tentativa só, sem a chave na resposta nem no log',
    async (_, statusCode) => {
      const doGenerate = vi.fn(() =>
        Promise.reject(
          new APICallError({
            message: `falha com x-api-key ${API_KEY}`,
            url: 'https://api.anthropic.com/v1/messages',
            requestBodyValues: { apiKey: API_KEY },
            statusCode,
            responseBody: `{"error":"${API_KEY}"}`,
            isRetryable: true,
          }),
        ),
      );
      const { logger, output } = captureLogger();

      const result = await testCall(anthropicLike(doGenerate), { prompt: 'oi' }, { logger });

      expect(result).toEqual({
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor recusou a chamada (${String(statusCode)})`,
      });
      expect(doGenerate).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(result)).not.toContain(API_KEY);
      expect(output()).toContain(String(statusCode));
      expect(output()).not.toContain(API_KEY);
    },
  );

  it('prazo esgotado vira provider_unavailable numa tentativa só', async () => {
    const doGenerate = vi.fn(
      ({ abortSignal }: { abortSignal?: AbortSignal }) =>
        new Promise<never>((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason as Error));
        }),
    );
    const started = Date.now();

    const result = await testCall(anthropicLike(doGenerate), { prompt: 'oi' }, { timeoutMs: 50 });

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(doGenerate).toHaveBeenCalledTimes(1);
  });

  it('o prazo do provedor fica abaixo do prazo do cliente do Backoffice', () => {
    expect(PROVIDER_TIMEOUT_MS).toBeLessThan(GENERATOR_CLIENT_TIMEOUT_MS);
  });

  it('erro desconhecido sobe para o servidor responder internal', async () => {
    const model = anthropicLike(() => Promise.reject(new TypeError('quebrou')));
    await expect(testCall(model, { prompt: 'oi' })).rejects.toThrow('quebrou');
  });
});
