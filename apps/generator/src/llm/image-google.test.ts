import { APICallError } from 'ai';
import { MockImageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryExecutionLog } from '../testing/memory-executions.ts';
import { generateImageLogged } from './generate-image.ts';
import { fixturePng } from './image-fixture.ts';
import { googleImageModelFrom } from './image-google.ts';
import { resolveImageModel } from './image.ts';

const ID = 'google:gemini-imagem-de-teste-1.0';
const MODEL = 'gemini-imagem-de-teste-1.0';
const SECRET = 'chave-secreta-do-provedor-de-imagem';
const PROVIDER_MESSAGE = `mensagem do provedor com ${SECRET}`;
const PNG_BASE64 = Buffer.from(fixturePng()).toString('base64');

type DoGenerate = MockImageModelV4['doGenerate'];
type Result = Awaited<ReturnType<DoGenerate>>;

const response = { timestamp: new Date(0), modelId: MODEL, headers: undefined };
const answer = (images: Result['images'], extra: Partial<Result> = {}): Result => ({
  images,
  warnings: [],
  response,
  ...extra,
});

function simulated(doGenerate: DoGenerate) {
  const calls = vi.fn(doGenerate);
  const model = googleImageModelFrom(
    ID,
    new MockImageModelV4({ modelId: MODEL, doGenerate: calls }),
  );
  return { model, calls };
}

const request = (prompt = 'Uma roseira podada no inverno') => ({
  prompt,
  abortSignal: AbortSignal.timeout(5_000),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('provedor de imagem do Google, com o modelo do AI SDK simulado', () => {
  it('devolve os bytes e o tipo da imagem, com o id configurado', async () => {
    const { model, calls } = simulated(() => Promise.resolve(answer([PNG_BASE64])));

    const result = await model.generate(request());

    expect(model).toMatchObject({ id: ID, provider: 'google' });
    expect(result.modelId).toBe(ID);
    expect(result.images).toHaveLength(1);
    expect(result.images[0]?.mediaType).toBe('image/png');
    expect([...(result.images[0]?.bytes ?? [])]).toEqual([...fixturePng()]);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('pede uma imagem só, com o pedido e o sinal de quem chama, sem tamanho nem proporção', async () => {
    const { model, calls } = simulated(() => Promise.resolve(answer([PNG_BASE64])));
    const sent = request('Capa: horta em vasos');

    await model.generate(sent);

    const options = calls.mock.calls[0]?.[0];
    expect(options).toMatchObject({ prompt: 'Capa: horta em vasos', n: 1 });
    expect(options?.size).toBeUndefined();
    expect(options?.aspectRatio).toBeUndefined();
    expect(options?.abortSignal).toBe(sent.abortSignal);
  });

  it('com proporção no pedido, envia a proporção na chamada, ainda sem tamanho', async () => {
    const { model, calls } = simulated(() => Promise.resolve(answer([PNG_BASE64])));

    await model.generate({ ...request('Capa: horta em vasos'), aspectRatio: '16:9' });

    const options = calls.mock.calls[0]?.[0];
    expect(options).toMatchObject({ prompt: 'Capa: horta em vasos', n: 1, aspectRatio: '16:9' });
    expect(options?.size).toBeUndefined();
  });

  it('resposta sem imagem vira lista vazia, sem tentar de novo e sem a mensagem do provedor', async () => {
    const { model, calls } = simulated(() =>
      Promise.resolve(
        answer([], {
          isRetryable: false,
          providerMetadata: { google: { images: [], finishReason: PROVIDER_MESSAGE } },
        }),
      ),
    );

    const result = await model.generate(request());

    expect(result).toEqual({ images: [], modelId: ID });
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('não repete a chamada recusada: uma tentativa só', async () => {
    const { model, calls } = simulated(() =>
      Promise.reject(
        new APICallError({
          message: PROVIDER_MESSAGE,
          url: 'https://provedor.test',
          requestBodyValues: {},
          statusCode: 503,
          isRetryable: true,
        }),
      ),
    );

    await expect(model.generate(request())).rejects.toSatisfy((error) =>
      APICallError.isInstance(error),
    );
    expect(calls).toHaveBeenCalledTimes(1);
  });
});

describe('provedor do Google na chamada registrada', () => {
  const opening = {
    source: { siteId: 'jardim' },
    inputs: { mode: 'generate' as const, profile: {} },
    stepId: 7,
  };

  function logged() {
    const log = memoryExecutionLog();
    const warn = vi.fn();
    const logger = { warn, error: vi.fn() } as unknown as NonNullable<
      Parameters<typeof generateImageLogged>[0]['logger']
    >;
    const deps = { log, now: () => new Date(0), timeoutMs: 5_000, logger };
    return { log, warn, deps };
  }

  it('cobra o preço por imagem do modelo configurado', async () => {
    const { model } = simulated(() => Promise.resolve(answer([PNG_BASE64])));
    const { log, deps } = logged();

    const result = await generateImageLogged(
      { ...deps, prices: { [ID]: 0.04 } },
      model,
      opening,
      'Uma roseira',
    );

    expect(result).toMatchObject({ ok: true, modelId: ID });
    expect(log.rows[0]?.open).toMatchObject({ model: ID });
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', model: ID, costUsd: 0.04 });
  });

  it('recusa com status vira provider_unavailable, sem a chave nem a mensagem do provedor', async () => {
    const { model } = simulated(() =>
      Promise.reject(
        new APICallError({
          message: PROVIDER_MESSAGE,
          url: `https://provedor.test/?key=${SECRET}`,
          requestBodyValues: { prompt: PROVIDER_MESSAGE },
          responseBody: PROVIDER_MESSAGE,
          statusCode: 429,
        }),
      ),
    );
    const { log, warn, deps } = logged();

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result).toEqual({
      ok: false,
      code: 'provider_unavailable',
      message: 'O provedor de imagem recusou a chamada (429)',
    });
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'failed',
      reason: 'provider_error',
      costUsd: null,
    });
    const seen = JSON.stringify([result, log.rows, warn.mock.calls]);
    expect(seen).not.toContain(SECRET);
    expect(seen).not.toContain('mensagem do provedor');
  });

  it('pedido barrado pelo provedor, sem imagem, fecha como invalid_output', async () => {
    const { model } = simulated(() => Promise.resolve(answer([], { isRetryable: false })));
    const { log, deps } = logged();

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'failed', reason: 'invalid_output' });
  });
});

describe('resolveImageModel com o Google', () => {
  it('devolve o provedor do Google com o id configurado', () => {
    expect(resolveImageModel(ID, { google: SECRET })).toMatchObject({ id: ID, provider: 'google' });
  });

  it('sem a chave, ou com ela vazia, cita IMAGE_API_KEY', () => {
    expect(() => resolveImageModel(ID)).toThrow(
      'O provedor de imagem google está sem chave no motor (IMAGE_API_KEY)',
    );
    expect(() => resolveImageModel(ID, { google: '' })).toThrow(/IMAGE_API_KEY/);
  });

  it('recusa outro provedor, modelo vazio e modelo do Google que não é Gemini', () => {
    expect(() => resolveImageModel('outro:modelo', { google: SECRET })).toThrow(
      'Modelo de imagem não suportado',
    );
    expect(() => resolveImageModel('google:', { google: SECRET })).toThrow(
      'Modelo de imagem não suportado',
    );
    expect(() => resolveImageModel('google:imagen-4.0-generate-001', { google: SECRET })).toThrow(
      'Modelo de imagem não suportado',
    );
  });

  it('chama a API do Gemini com o modelo da configuração e a chave só no cabeçalho', async () => {
    const fetchSpy = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ inlineData: { mimeType: 'image/png', data: PNG_BASE64 } }],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 1120, totalTokenCount: 1128 },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const result = await resolveImageModel(ID, { google: SECRET }).generate(
      request('Capa: horta em vasos'),
    );

    expect(result.modelId).toBe(ID);
    expect([...(result.images[0]?.bytes ?? [])]).toEqual([...fixturePng()]);
    expect(result.images[0]?.mediaType).toBe('image/png');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    if (typeof url !== 'string' || typeof init?.body !== 'string') {
      throw new Error('a chamada ao provedor não veio com URL e corpo em texto');
    }
    const address = new URL(url);
    expect(address.hostname).toBe('generativelanguage.googleapis.com');
    expect(address.pathname).toContain(`/models/${MODEL}:`);
    expect(url).not.toContain(SECRET);
    expect(new Headers(init.headers).get('x-goog-api-key')).toBe(SECRET);
    expect(init.body).toContain('Capa: horta em vasos');
    expect(init.body).not.toContain(SECRET);
  });
});
