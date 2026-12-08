import { APICallError } from 'ai';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { FAILURE_REASONS } from '../executions.ts';
import { memoryExecutionLog } from '../testing/memory-executions.ts';
import { generateImageLogged, IMAGE_EXECUTION_REF, type ImageLogged } from './generate-image.ts';
import { fixtureImageModel, FIXTURE_IMAGE_MEDIA_TYPE } from './image-fixture.ts';
import {
  ImageProviderError,
  ImageProviderKeyMissingError,
  type ImageResponse,
  type ResolvedImageModel,
} from './image.ts';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const SECRET = 'sk-chave-secreta-do-provedor';
const PROVIDER_MESSAGE = `mensagem do provedor com ${SECRET}`;

const opening = {
  source: { siteId: 'jardim' },
  inputs: { mode: 'generate' as const, profile: {} },
  stepId: 7,
};

function setup(overrides: Partial<ImageLogged> = {}) {
  const log = memoryExecutionLog();
  const deps: ImageLogged = {
    log,
    now: () => new Date(0),
    timeoutMs: 5_000,
    logger: undefined,
    ...overrides,
  };
  return { log, deps };
}

/** Modelo de imagem de teste, com o id e a resposta dados. */
function imageModel(
  id: string,
  generate: ResolvedImageModel['generate'],
): ResolvedImageModel & { calls: ReturnType<typeof vi.fn> } {
  const calls = vi.fn(generate);
  return { id, provider: 'fixture', generate: calls, calls };
}

describe('generateImageLogged', () => {
  it('em fixture, devolve um PNG válido e fecha a execução succeeded com custo zero', async () => {
    const { log, deps } = setup();

    const result = await generateImageLogged(deps, fixtureImageModel(), opening, 'Uma roseira');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.image.mediaType).toBe(FIXTURE_IMAGE_MEDIA_TYPE);
    expect([...result.image.bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(result.runId).toBe('1');
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]?.open).toMatchObject({
      ...opening,
      recipe: IMAGE_EXECUTION_REF,
      prompt: { system: '', prompt: 'Uma roseira' },
      model: 'fixture',
    });
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'succeeded',
      model: 'fixture',
      usage: null,
      costUsd: 0,
    });
  });

  it('com o provedor em vigor sem chave, fecha como failed sem custo, sem chamar ninguém', async () => {
    const { log, deps } = setup();
    const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
    vi.stubGlobal('fetch', fetchSpy);
    const missing = new ImageProviderKeyMissingError('openrouter', 'openrouter:fornecedor/modelo');

    try {
      const result = await generateImageLogged(deps, missing, opening, 'Uma roseira');

      expect(result).toEqual({
        ok: false,
        code: 'provider_unavailable',
        message: 'O provedor de imagem openrouter está sem chave no motor (OPENROUTER_API_KEY)',
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]?.open).toMatchObject({ model: 'openrouter:fornecedor/modelo' });
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'failed',
      reason: 'provider_key_missing',
      model: 'openrouter:fornecedor/modelo',
      usage: null,
      costUsd: null,
    });
  });

  it('sem conseguir abrir a execução, não chama o provedor', async () => {
    const { log, deps } = setup();
    log.failOpen();
    const model = imageModel('fixture', fixtureImageModel().generate);

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result).toEqual({
      ok: false,
      code: 'internal',
      message: 'Não foi possível registrar a execução',
    });
    expect(model.calls).not.toHaveBeenCalled();
    expect(log.rows).toHaveLength(0);
  });

  it.each([
    ['ImageProviderError', new ImageProviderError(429), '429'],
    [
      'APICallError',
      new APICallError({
        message: PROVIDER_MESSAGE,
        url: 'https://provedor.test/v1/images',
        requestBodyValues: { apiKey: SECRET },
        statusCode: 503,
        responseBody: PROVIDER_MESSAGE,
      }),
      '503',
    ],
  ])(
    'recusa do provedor (%s) fecha como failed com o motivo, sem a chave nem a mensagem dele',
    async (_, error, status) => {
      const lines: string[] = [];
      const logger = pino({ level: 'debug' }, { write: (line: string) => lines.push(line) });
      const { log, deps } = setup({ logger });
      const model = imageModel('teste:imagem', () => Promise.reject(error));

      const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

      expect(result).toEqual({
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor de imagem recusou a chamada (${status})`,
      });
      expect(log.rows[0]?.close).toMatchObject({
        outcome: 'failed',
        reason: 'provider_error',
        model: 'teste:imagem',
        usage: null,
        costUsd: null,
      });
      const recorded = JSON.stringify({ result, rows: log.rows, lines });
      expect(recorded).not.toContain(SECRET);
      expect(recorded).not.toContain(PROVIDER_MESSAGE);
    },
  );

  it('prazo esgotado fecha como failed com provider_timeout, mesmo com provedor que ignora o sinal', async () => {
    const { log, deps } = setup({ timeoutMs: 20 });
    const model = imageModel('teste:imagem', () => new Promise<ImageResponse>(() => undefined));

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'failed', reason: 'provider_timeout' });
  });

  it('provedor sem imagem na resposta fecha como failed com invalid_output', async () => {
    const { log, deps } = setup();
    const model = imageModel('teste:imagem', () =>
      Promise.resolve({ images: [], modelId: 'teste:imagem' }),
    );

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'failed',
      reason: 'invalid_output',
      costUsd: null,
    });
  });

  it('erro desconhecido fecha como failed com internal e sobe', async () => {
    const { log, deps } = setup();
    const model = imageModel('teste:imagem', () => Promise.reject(new TypeError('quebrou')));

    await expect(generateImageLogged(deps, model, opening, 'Uma roseira')).rejects.toThrow(
      'quebrou',
    );
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'failed', reason: 'internal' });
  });

  it('todo motivo gravado é um dos FAILURE_REASONS', () => {
    const reasons = ['provider_error', 'provider_timeout', 'invalid_output', 'internal'];
    expect(FAILURE_REASONS).toEqual(expect.arrayContaining(reasons));
  });

  it('modelo de imagem fora da tabela de preços fecha com custo desconhecido (null), não zero', async () => {
    const { log, deps } = setup();
    const model = imageModel('teste:fora-da-tabela', fixtureImageModel().generate);

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result.ok).toBe(true);
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', costUsd: null });
  });

  it('cobra o preço por imagem do modelo configurado, vezes as imagens devolvidas', async () => {
    const { log, deps } = setup({ prices: { 'teste:imagem': 0.04 } });
    const fixture = await fixtureImageModel().generate({
      prompt: '',
      abortSignal: AbortSignal.timeout(1000),
    });
    const image = fixture.images[0];
    if (image === undefined) throw new Error('fixture sem imagem');
    const model = imageModel('teste:imagem', () =>
      Promise.resolve({ images: [image, image], modelId: 'teste:imagem-002' }),
    );

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result).toMatchObject({ ok: true, modelId: 'teste:imagem-002' });
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'succeeded',
      model: 'teste:imagem-002',
      costUsd: 0.08,
    });
  });

  it('custo informado pelo provedor vale mais que o preço de tabela', async () => {
    const { log, deps } = setup({ prices: { 'teste:imagem': 0.04 } });
    const model = imageModel('teste:imagem', async (request) => {
      const response = await fixtureImageModel().generate(request);
      return { ...response, modelId: 'teste:imagem', costUsd: 0.0123 };
    });

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result.ok).toBe(true);
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', costUsd: 0.0123 });
  });

  it('custo informado é gravado mesmo com o modelo fora da tabela', async () => {
    const { log, deps } = setup({ prices: {} });
    const model = imageModel('teste:fora-da-tabela', async (request) => {
      const response = await fixtureImageModel().generate(request);
      return { ...response, costUsd: 0.02 };
    });

    await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', costUsd: 0.02 });
  });

  it('repassa a proporção das opções ao provedor, sem mudar o registro da execução', async () => {
    const { log, deps } = setup();
    const model = imageModel('fixture', fixtureImageModel().generate);

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira', {
      aspectRatio: '16:9',
    });

    expect(result.ok).toBe(true);
    expect(model.calls).toHaveBeenCalledTimes(1);
    expect(model.calls.mock.calls[0]?.[0]).toMatchObject({
      prompt: 'Uma roseira',
      aspectRatio: '16:9',
    });
    expect(log.rows[0]?.open).toMatchObject({
      ...opening,
      recipe: IMAGE_EXECUTION_REF,
      prompt: { system: '', prompt: 'Uma roseira' },
    });
  });

  it('sem proporção, o pedido ao provedor não leva a chave da proporção', async () => {
    const { deps } = setup();
    const model = imageModel('fixture', fixtureImageModel().generate);

    await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(model.calls.mock.calls[0]?.[0]).not.toHaveProperty('aspectRatio');
  });

  it('a imagem com proporção custa o mesmo preço por imagem da tabela', async () => {
    const { log, deps } = setup({ prices: { 'teste:imagem': 0.04 } });
    const model = imageModel('teste:imagem', async (request) => {
      const response = await fixtureImageModel().generate(request);
      return { ...response, modelId: 'teste:imagem' };
    });

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira', {
      aspectRatio: '16:9',
    });

    expect(result.ok).toBe(true);
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', costUsd: 0.04 });
  });

  it('falha ao fechar não perde a imagem já gerada', async () => {
    const { log, deps } = setup();
    log.failClose();

    const result = await generateImageLogged(deps, fixtureImageModel(), opening, 'Uma roseira');

    expect(result.ok).toBe(true);
    expect(log.rows[0]?.close).toBeUndefined();
  });
});
