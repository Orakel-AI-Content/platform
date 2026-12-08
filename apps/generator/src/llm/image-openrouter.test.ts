import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryExecutionLog } from '../testing/memory-executions.ts';
import { generateImageLogged } from './generate-image.ts';
import { fixturePng } from './image-fixture.ts';
import { OPENROUTER_IMAGES_URL, openrouterImageModel } from './image-openrouter.ts';
import { ImageProviderError, resolveImageModel } from './image.ts';

const MODEL = 'google/gemini-imagem-de-teste-1.0';
const ID = `openrouter:${MODEL}`;
const SECRET = 'sk-or-chave-secreta-do-openrouter';
const PROVIDER_MESSAGE = `mensagem do provedor com ${SECRET}`;
const PNG_BASE64 = Buffer.from(fixturePng()).toString('base64');

const answer = (extra: Record<string, unknown> = {}) => ({
  created: 1_748_372_400,
  data: [{ b64_json: PNG_BASE64, media_type: 'image/png' }],
  ...extra,
});

/** Troca o `fetch` global pela resposta dada; nenhuma chamada sai para a rede. */
function simulated(respond: () => Response | Promise<Response>) {
  const fetchSpy = vi.fn<typeof fetch>(() => Promise.resolve(respond()));
  vi.stubGlobal('fetch', fetchSpy);
  return { model: resolveImageModel(ID, { openrouter: SECRET }), fetchSpy };
}

/** O endereço, os cabeçalhos e o corpo (já lido como JSON) da única chamada feita. */
function sent(fetchSpy: ReturnType<typeof simulated>['fetchSpy']) {
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  const [url, init] = fetchSpy.mock.calls[0] ?? [];
  if (typeof url !== 'string' || typeof init?.body !== 'string') {
    throw new Error('a chamada ao provedor não veio com URL e corpo em texto');
  }
  const body: unknown = JSON.parse(init.body);
  return { url, init, text: init.body, body, headers: new Headers(init.headers) };
}

const request = (prompt = 'Uma roseira podada no inverno') => ({
  prompt,
  abortSignal: AbortSignal.timeout(5_000),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('provedor de imagem do OpenRouter, com a API simulada', () => {
  it('devolve os bytes e o tipo da imagem, com o id configurado e o custo informado', async () => {
    const { model, fetchSpy } = simulated(() =>
      Response.json(answer({ usage: { prompt_tokens: 0, completion_tokens: 1120, cost: 0.041 } })),
    );

    const result = await model.generate(request());

    expect(model).toMatchObject({ id: ID, provider: 'openrouter' });
    expect(result.modelId).toBe(ID);
    expect(result.costUsd).toBe(0.041);
    expect(result.images).toHaveLength(1);
    expect(result.images[0]?.mediaType).toBe('image/png');
    expect([...(result.images[0]?.bytes ?? [])]).toEqual([...fixturePng()]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('pede uma imagem ao endpoint de imagens, com o modelo sem o prefixo e a chave só no cabeçalho', async () => {
    const { model, fetchSpy } = simulated(() => Response.json(answer()));
    const asked = request('Capa: horta em vasos');

    await model.generate(asked);

    const { url, init, text, body, headers } = sent(fetchSpy);
    expect(url).toBe(OPENROUTER_IMAGES_URL);
    expect(url).toBe('https://openrouter.ai/api/v1/images');
    expect(init.method).toBe('POST');
    expect(init.signal).toBe(asked.abortSignal);
    expect(headers.get('authorization')).toBe(`Bearer ${SECRET}`);
    expect(body).toEqual({
      model: MODEL,
      prompt: 'Capa: horta em vasos',
      n: 1,
      response_format: 'b64_json',
    });
    expect(body).not.toHaveProperty('aspect_ratio');
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('openrouter:');
  });

  it('com proporção no pedido, envia a proporção no campo aspect_ratio', async () => {
    const { model, fetchSpy } = simulated(() => Response.json(answer()));

    await model.generate({ ...request('Capa: horta em vasos'), aspectRatio: '16:9' });

    expect(sent(fetchSpy).body).toMatchObject({ model: MODEL, n: 1, aspect_ratio: '16:9' });
  });

  it.each([
    ['sem usage', {}],
    ['usage sem cost', { usage: { prompt_tokens: 0 } }],
    ['cost nulo', { usage: { cost: null } }],
  ])('%s: devolve a imagem sem custo informado', async (_, extra) => {
    const { model } = simulated(() => Response.json(answer(extra)));

    const result = await model.generate(request());

    expect(result.images).toHaveLength(1);
    expect(result).not.toHaveProperty('costUsd');
  });

  it.each([400, 401, 402, 403, 429, 502])(
    'status %i sobe como ImageProviderError só com o status, sem tentar de novo',
    async (status) => {
      const { model, fetchSpy } = simulated(() =>
        Response.json(
          { error: { code: status, message: PROVIDER_MESSAGE, metadata: { key: SECRET } } },
          { status },
        ),
      );

      const error: unknown = await model.generate(request()).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ImageProviderError);
      expect(error).toMatchObject({ statusCode: status });
      expect(String(error)).not.toContain(SECRET);
      expect(String(error)).not.toContain('mensagem do provedor');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    },
  );

  it('falha de rede sobe como ImageProviderError sem status, sem a mensagem original', async () => {
    const fetchSpy = vi.fn<typeof fetch>(() => Promise.reject(new TypeError(PROVIDER_MESSAGE)));
    vi.stubGlobal('fetch', fetchSpy);
    const model = openrouterImageModel(ID, MODEL, SECRET);

    const error: unknown = await model.generate(request()).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ImageProviderError);
    expect(error).toMatchObject({ statusCode: undefined });
    expect(String(error)).not.toContain(SECRET);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['lista vazia', () => Response.json({ data: [] })],
    ['sem data', () => Response.json({ created: 1 })],
    ['imagem por url, sem b64_json', () => Response.json({ data: [{ url: 'https://x.test/a' }] })],
    ['sem media_type', () => Response.json({ data: [{ b64_json: PNG_BASE64 }] })],
    ['b64_json que não é texto', () => Response.json({ data: [{ b64_json: 7, media_type: 'a' }] })],
    ['custo que não é número', () => Response.json(answer({ usage: { cost: 'caro' } }))],
    ['corpo que não é objeto', () => Response.json('ok')],
    ['corpo que não é JSON', () => new Response('<html>erro</html>', { status: 200 })],
  ])('resposta fora do formato (%s) vira lista vazia, sem derrubar', async (_, respond) => {
    const { model, fetchSpy } = simulated(respond);

    const result = await model.generate(request());

    expect(result).toEqual({ images: [], modelId: ID });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('provedor do OpenRouter na chamada registrada', () => {
  const opening = {
    source: { siteId: 'jardim' },
    inputs: { mode: 'generate' as const, profile: {} },
    stepId: 7,
  };

  function logged(timeoutMs = 5_000) {
    const log = memoryExecutionLog();
    const lines: string[] = [];
    const logger = pino({ level: 'debug' }, { write: (line: string) => lines.push(line) });
    return { log, lines, deps: { log, now: () => new Date(0), timeoutMs, logger } };
  }

  it('devolve a imagem e grava o modelo inteiro, com a barra', async () => {
    simulated(() => Response.json(answer({ usage: { cost: 0.041 } })));
    const { log, deps } = logged();
    const model = resolveImageModel(ID, { openrouter: SECRET });

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result).toMatchObject({ ok: true, modelId: ID });
    if (!result.ok) return;
    expect(result.image.mediaType).toBe('image/png');
    expect([...result.image.bytes]).toEqual([...fixturePng()]);
    expect(log.rows[0]?.open).toMatchObject({ model: ID });
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', model: ID });
  });

  it('grava o usage.cost da resposta, mesmo com outro preço na tabela', async () => {
    const { model } = simulated(() => Response.json(answer({ usage: { cost: 0.041 } })));
    const { log, deps } = logged();

    await generateImageLogged({ ...deps, prices: { [ID]: 0.5 } }, model, opening, 'Uma roseira');

    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', costUsd: 0.041 });
  });

  it('usage.cost zero é custo zero, não o preço de tabela', async () => {
    const { model } = simulated(() => Response.json(answer({ usage: { cost: 0 } })));
    const { log, deps } = logged();

    await generateImageLogged({ ...deps, prices: { [ID]: 0.5 } }, model, opening, 'Uma roseira');

    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', costUsd: 0 });
  });

  it('sem usage.cost, grava o preço de tabela; fora da tabela, nulo', async () => {
    const { model } = simulated(() => Response.json(answer()));
    const priced = logged();
    const unknown = logged();

    await generateImageLogged(
      { ...priced.deps, prices: { [ID]: 0.5 } },
      model,
      opening,
      'Uma roseira',
    );
    await generateImageLogged({ ...unknown.deps, prices: {} }, model, opening, 'Uma roseira');

    expect(priced.log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', costUsd: 0.5 });
    expect(unknown.log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', costUsd: null });
  });

  it.each([402, 403, 429, 500])(
    'recusa com status %i vira provider_unavailable com custo nulo, sem a chave nem a mensagem do provedor',
    async (status) => {
      const { model } = simulated(() =>
        Response.json({ error: { code: status, message: PROVIDER_MESSAGE } }, { status }),
      );
      const { log, lines, deps } = logged();

      const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

      expect(result).toEqual({
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor de imagem recusou a chamada (${String(status)})`,
      });
      expect(log.rows[0]?.close).toMatchObject({
        outcome: 'failed',
        reason: 'provider_error',
        model: ID,
        usage: null,
        costUsd: null,
      });
      const seen = JSON.stringify({ result, rows: log.rows, lines });
      expect(seen).not.toContain(SECRET);
      expect(seen).not.toContain('mensagem do provedor');
    },
  );

  it('resposta fora do formato fecha como invalid_output, com custo nulo', async () => {
    const { model } = simulated(() => Response.json({ data: [{ url: 'https://x.test/a' }] }));
    const { log, deps } = logged();

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result).toEqual({
      ok: false,
      code: 'provider_unavailable',
      message: 'O provedor de imagem não devolveu imagem',
    });
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'failed',
      reason: 'invalid_output',
      costUsd: null,
    });
  });

  it('prazo estourado fecha como provider_timeout, com custo nulo', async () => {
    const fetchSpy = vi.fn<typeof fetch>(
      (_, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('abortado', 'AbortError'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const { log, lines, deps } = logged(20);
    const model = resolveImageModel(ID, { openrouter: SECRET });

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result).toEqual({
      ok: false,
      code: 'provider_unavailable',
      message: 'O provedor de imagem não respondeu em 0.02 s',
    });
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'failed',
      reason: 'provider_timeout',
      costUsd: null,
    });
    expect(JSON.stringify({ result, rows: log.rows, lines })).not.toContain(SECRET);
  });

  it('o valor da chave não aparece em log, resposta nem linha da execução, no sucesso', async () => {
    simulated(() => Response.json(answer({ usage: { cost: 0.041 } })));
    const { log, lines, deps } = logged();
    const model = resolveImageModel(ID, { openrouter: SECRET });

    const result = await generateImageLogged(deps, model, opening, 'Uma roseira');

    expect(result.ok).toBe(true);
    const seen = JSON.stringify({ result: { ...result, image: undefined }, rows: log.rows, lines });
    expect(seen).not.toContain(SECRET);
  });
});

describe('resolveImageModel com o OpenRouter', () => {
  it('aceita o identificador com barra inteiro e devolve o provedor do OpenRouter', () => {
    expect(resolveImageModel(ID, { openrouter: SECRET })).toMatchObject({
      id: ID,
      provider: 'openrouter',
    });
    const withVariant = 'openrouter:black-forest-labs/flux-de-teste:beta';
    expect(resolveImageModel(withVariant, { openrouter: SECRET }).id).toBe(withVariant);
  });

  it('usa a chave do OpenRouter, não a do Google', async () => {
    const fetchSpy = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(answer())));
    vi.stubGlobal('fetch', fetchSpy);
    const model = resolveImageModel(ID, { google: 'chave-do-google', openrouter: SECRET });

    await model.generate(request());

    const init = fetchSpy.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${SECRET}`);
    expect(JSON.stringify(init)).not.toContain('chave-do-google');
  });

  it('sem a chave do OpenRouter, ou com ela vazia, cita OPENROUTER_API_KEY, mesmo com a do Google', () => {
    expect(() => resolveImageModel(ID)).toThrow(
      'O provedor de imagem openrouter está sem chave no motor (OPENROUTER_API_KEY)',
    );
    expect(() => resolveImageModel(ID, { openrouter: '' })).toThrow(/OPENROUTER_API_KEY/);
    expect(() => resolveImageModel(ID, { google: 'chave-do-google' })).toThrow(
      /OPENROUTER_API_KEY/,
    );
  });

  it('recusa o modelo do OpenRouter sem fornecedor', () => {
    expect(() => resolveImageModel('openrouter:modelo', { openrouter: SECRET })).toThrow(
      'Modelo de imagem não suportado',
    );
    expect(() => resolveImageModel('openrouter:', { openrouter: SECRET })).toThrow(
      'Modelo de imagem não suportado',
    );
  });
});
