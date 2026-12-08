import { Writable } from 'node:stream';
import {
  COMMENT_MAX_LENGTH,
  IMAGE_PLAN_RECIPE_ID,
  RegenerateImageResponseSchema,
  type ImagePlanRecipeOutput,
} from '@orakel/generator-contract';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createImageUploader,
  MEDIA_UPLOADS_PATH,
  type UploadImage,
} from '../backoffice/media-uploads.ts';
import { FIXTURE_RECIPE_OUTPUTS } from '../llm/fixture.ts';
import { IMAGE_EXECUTION_REF } from '../llm/generate-image.ts';
import { fixtureImageModel, fixturePng } from '../llm/image-fixture.ts';
import {
  ImageProviderError,
  resolveImageModel,
  settingsImageModel,
  singleImageModel,
  type ImageModelSource,
  type ResolvedImageModel,
} from '../llm/image.ts';
import {
  ProviderKeyMissingError,
  resolveModel,
  settingsModels,
  singleModel,
  type ModelSet,
  type ResolvedModel,
} from '../llm/model.ts';
import { StageError } from '../pipelines/pipeline.ts';
import { anotherImageRequest, articleImagePlanRecipe } from '../recipes/article-image-plan.ts';
import { memorySettingsStore } from '../testing/memory-settings.ts';
import { memoryExecutionLog, type MemoryExecutionLog } from '../testing/memory-executions.ts';
import { memoryUploadStore, type MemoryUploadStore } from '../testing/memory-uploads.ts';
import {
  REGENERATE_IMAGE_TIMEOUT_MS,
  REGENERATE_RECIPE_TIMEOUT_MS,
  REGENERATE_UPLOAD_TIMEOUT_MS,
  regenerateImage,
  type RegenerateImageOptions,
} from './regenerate-image.ts';

const BACKOFFICE_URL = 'http://backoffice-web:3000';
const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';
const API_KEY = 'sk-ant-chave-que-nunca-pode-vazar';
/** GENERATOR_IMAGE_TIMEOUT_MS de apps/backoffice/src/domain/generator/client.ts (app não importa app). */
const GENERATOR_IMAGE_CLIENT_TIMEOUT_MS = 130_000;

const SOURCE = { siteId: 'jardim', contentId: 7 };
const PROFILE = {
  theme_audience: 'Jardinagem para quem mora em apartamento.',
  visual_style: 'Fotos claras, luz natural, sem pessoas.',
};
const REQUEST = {
  source: SOURCE,
  profile: PROFILE,
  title: 'Como podar roseiras',
  currentAlt: 'Roseira recém-podada',
  comment: 'Mostre a tesoura em primeiro plano.',
};
const FIXTURE_COVER = (FIXTURE_RECIPE_OUTPUTS[IMAGE_PLAN_RECIPE_ID] as ImagePlanRecipeOutput).cover;

type Call = { method: string; url: URL; body: unknown };

let log: MemoryExecutionLog;
let store: MemoryUploadStore;
let calls: Call[];
let registerStatus: number;
let uploadImage: UploadImage;

/** Backoffice simulado: só o registro do envio responde; a consulta do estado fica registrada. */
const backofficeFetch = vi.fn<typeof globalThis.fetch>((input, init) => {
  const url = new URL(
    input instanceof URL ? input.href : typeof input === 'string' ? input : input.url,
  );
  calls.push({
    method: init?.method ?? 'GET',
    url,
    body: init?.body === undefined ? undefined : JSON.parse(init.body as string),
  });
  return Promise.resolve(
    new Response(JSON.stringify({ uploadKey: 'x', status: 'processando' }), {
      status: registerStatus,
      headers: { 'content-type': 'application/json' },
    }),
  );
});

const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));

beforeEach(() => {
  log = memoryExecutionLog();
  store = memoryUploadStore();
  calls = [];
  registerStatus = 201;
  backofficeFetch.mockClear();
  uploadImage = createImageUploader(store, {
    baseUrl: BACKOFFICE_URL,
    token: GENERATOR_TOKEN,
    fetch: backofficeFetch,
  });
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const fixtureModels = () => singleModel(resolveModel('fixture'));

function run(
  body: unknown,
  {
    models = fixtureModels(),
    imageModel = fixtureImageModel(),
    imageModels = singleImageModel(imageModel),
    upload = uploadImage,
    ...options
  }: RegenerateImageOptions & {
    models?: ModelSet;
    imageModel?: ResolvedImageModel;
    imageModels?: ImageModelSource;
    upload?: UploadImage;
  } = {},
) {
  return regenerateImage({ models, imageModels, log, uploadImage: upload }, body, options);
}

/** Modelo de texto que guarda o pedido recebido e responde com `text`. */
function recordingModel(text: string | Error) {
  const prompts: { system: string; user: string }[] = [];
  const model: ResolvedModel = {
    id: 'anthropic:claude-haiku-5-5',
    provider: 'anthropic',
    languageModel: new MockLanguageModelV4({
      provider: 'anthropic.messages',
      modelId: 'claude-haiku-5-5',
      doGenerate: (options) => {
        const system = options.prompt.find((message) => message.role === 'system');
        const user = options.prompt.find((message) => message.role === 'user');
        prompts.push({
          system: typeof system?.content === 'string' ? system.content : '',
          user: JSON.stringify(user?.content ?? ''),
        });
        if (text instanceof Error) return Promise.reject(text);
        return Promise.resolve({
          content: [{ type: 'text', text }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 30, noCache: 30, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 12, text: 12, reasoning: undefined },
          },
          response: { modelId: 'claude-haiku-5-5-20261001' },
          warnings: [],
        });
      },
    }),
  };
  return { model, prompts };
}

/** Logger que guarda tudo o que escreve, para conferir o que não pode aparecer. */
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

describe('regenerateImage', () => {
  it('em fixture, devolve a chave do envio da imagem nova e um texto alternativo', async () => {
    const result = await run(REQUEST);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(RegenerateImageResponseSchema.parse(result.value)).toEqual(result.value);
    expect(result.value.alt).toBe(FIXTURE_COVER.alt);
    expect(result.value.uploadKey).toMatch(/^uploads\/jardim\/[0-9a-f-]{36}\.png$/);
    // Sem rede do motor: nem o LLM nem a imagem em fixture chamam o fetch global.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a chave devolvida é a gravada, o registro leva a mesma chave e nenhum estado é consultado', async () => {
    const result = await run(REQUEST);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect([...store.objects.keys()]).toEqual([result.value.uploadKey]);
    expect(store.objects.get(result.value.uploadKey)).toEqual(fixturePng());
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url.pathname).toBe(MEDIA_UPLOADS_PATH);
    expect(calls[0]?.body).toMatchObject({
      siteId: SOURCE.siteId,
      uploadKey: result.value.uploadKey,
    });
  });

  it('registra a execução da receita e a da imagem com o site e o conteúdo do pedido', async () => {
    await run(REQUEST);

    expect(log.rows).toHaveLength(2);
    const [recipeRun, imageRun] = log.rows;
    expect(recipeRun?.open.source).toEqual(SOURCE);
    expect(recipeRun?.open.recipe).toEqual({
      id: IMAGE_PLAN_RECIPE_ID,
      version: articleImagePlanRecipe.version,
    });
    expect(recipeRun?.close).toMatchObject({ outcome: 'succeeded' });
    expect(imageRun?.open.source).toEqual(SOURCE);
    expect(imageRun?.open.recipe).toEqual(IMAGE_EXECUTION_REF);
    expect(imageRun?.open.prompt.prompt).toBe(FIXTURE_COVER.prompt);
    expect(imageRun?.close).toMatchObject({ outcome: 'succeeded' });
    const inputs = { mode: 'generate', profile: PROFILE, request: anotherImageRequest(REQUEST) };
    expect(recipeRun?.open.inputs).toEqual(inputs);
    expect(imageRun?.open.inputs).toEqual(inputs);
  });

  it('pede à receita só a capa, com o título, o texto alternativo atual e o comentário', async () => {
    const { model, prompts } = recordingModel(
      JSON.stringify({
        cover: { prompt: 'Tesoura de poda em primeiro plano.', alt: 'Tesoura de poda' },
        bodyImages: [],
      }),
    );

    const result = await run(REQUEST, { models: singleModel(model) });

    expect(result).toEqual({
      ok: true,
      value: { uploadKey: expect.any(String) as string, alt: 'Tesoura de poda' },
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.system).toContain(articleImagePlanRecipe.instructions);
    expect(prompts[0]?.user).toContain('Como podar roseiras');
    expect(prompts[0]?.user).toContain('Roseira recém-podada');
    expect(prompts[0]?.user).toContain('Mostre a tesoura em primeiro plano.');
    expect(prompts[0]?.user).toContain(PROFILE.visual_style);
    expect(log.rows[1]?.open.prompt.prompt).toBe('Tesoura de poda em primeiro plano.');
  });

  it('plano com imagem do corpo é saída inválida: nada é gerado nem gravado', async () => {
    const { model } = recordingModel(
      JSON.stringify({
        cover: { prompt: 'Capa.', alt: 'Capa' },
        bodyImages: [{ prompt: 'Corpo.', alt: 'Corpo', afterBlock: 1 }],
      }),
    );

    const result = await run(REQUEST, { models: singleModel(model) });

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(log.rows).toHaveLength(1);
    expect(store.objects.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('pedido fora do schema responde bad_request, sem execução nem envio', async () => {
    for (const body of [
      {},
      { ...REQUEST, source: { siteId: 'jardim' } },
      { ...REQUEST, comment: '  ' },
      { ...REQUEST, comment: 'a'.repeat(COMMENT_MAX_LENGTH + 1) },
      { ...REQUEST, title: '' },
      { ...REQUEST, currentAlt: undefined },
      'texto',
    ]) {
      expect(await run(body)).toMatchObject({ ok: false, code: 'bad_request' });
    }
    expect(log.rows).toHaveLength(0);
    expect(store.objects.size).toBe(0);
  });

  it('sem a seção de estilo visual, recusa com as seções que faltam, sem chamada paga', async () => {
    const { model, prompts } = recordingModel('{}');
    const generate = vi.fn(fixtureImageModel().generate);

    const result = await run(
      { ...REQUEST, profile: { theme_audience: PROFILE.theme_audience, visual_style: '  ' } },
      { models: singleModel(model), imageModel: { ...fixtureImageModel(), generate } },
    );

    expect(result).toEqual({
      ok: false,
      code: 'missing_profile_sections',
      message: 'O perfil não tem as seções exigidas pela receita',
      missingSections: ['visual_style'],
    });
    expect(prompts).toHaveLength(0);
    expect(generate).not.toHaveBeenCalled();
    expect(log.rows).toHaveLength(0);
    expect(store.objects.size).toBe(0);
  });

  it('sem nenhuma das seções exigidas, lista as duas', async () => {
    const result = await run({ ...REQUEST, profile: {} });

    expect(result).toMatchObject({
      ok: false,
      code: 'missing_profile_sections',
      missingSections: ['theme_audience', 'visual_style'],
    });
  });

  it('com a receita falhando, responde o erro do contrato sem gerar nem gravar imagem', async () => {
    const { model } = recordingModel(
      new APICallError({
        message: `falha com ${API_KEY}`,
        url: 'https://api.anthropic.com/v1/messages',
        requestBodyValues: {},
        statusCode: 529,
      }),
    );
    const generate = vi.fn(fixtureImageModel().generate);

    const result = await run(REQUEST, {
      models: singleModel(model),
      imageModel: { ...fixtureImageModel(), generate },
    });

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(JSON.stringify(result)).not.toContain(API_KEY);
    expect(generate).not.toHaveBeenCalled();
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'failed' });
    expect(store.objects.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('com a imagem falhando, responde provider_unavailable e nenhum envio é gravado nem registrado', async () => {
    const capture = captureLogger();
    const imageModel: ResolvedImageModel = {
      ...fixtureImageModel(),
      generate: () => Promise.reject(new ImageProviderError(429)),
    };

    const result = await run(REQUEST, { imageModel, logger: capture.logger });

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(log.rows).toHaveLength(2);
    expect(log.rows[1]?.close).toMatchObject({ outcome: 'failed', reason: 'provider_error' });
    expect(store.objects.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('provedor em vigor sem chave: erro que o nomeia, execução da receita falha e nenhuma imagem', async () => {
    const generate = vi.fn<ResolvedImageModel['generate']>();
    const models: ModelSet = {
      default: resolveModel('fixture'),
      forRecipe: () =>
        Promise.reject(new ProviderKeyMissingError('openrouter', 'openrouter:fornecedor/modelo-x')),
    };

    const result = await run(REQUEST, {
      models,
      imageModel: { ...fixtureImageModel(), generate },
    });

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(result.ok ? '' : result.message).toContain('openrouter');
    expect(generate).not.toHaveBeenCalled();
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]?.open.model).toBe('openrouter:fornecedor/modelo-x');
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'failed',
      reason: 'provider_key_missing',
      usage: null,
      costUsd: null,
    });
    expect(store.objects.size).toBe(0);
  });

  it('configuração do provedor ilegível: internal, sem chamar o LLM, a imagem nem abrir execução', async () => {
    const { model, prompts } = recordingModel('{}');
    const generate = vi.fn<ResolvedImageModel['generate']>();
    const unreadable = { read: () => Promise.reject(new Error('connect ECONNREFUSED')) };
    const models = settingsModels(unreadable, singleModel(model), () => model);

    const result = await run(REQUEST, {
      models,
      imageModel: { ...fixtureImageModel(), generate },
    });

    expect(result).toEqual({
      ok: false,
      code: 'internal',
      message: 'Não foi possível ler a configuração do provedor de IA',
    });
    expect(prompts).toHaveLength(0);
    expect(generate).not.toHaveBeenCalled();
    expect(log.rows).toHaveLength(0);
    expect(store.objects.size).toBe(0);
  });

  it('sem conseguir abrir o registro, responde internal sem chamar o LLM', async () => {
    const { model, prompts } = recordingModel('{}');
    log.failOpen();

    const result = await run(REQUEST, { models: singleModel(model) });

    expect(result).toMatchObject({ ok: false, code: 'internal' });
    expect(prompts).toHaveLength(0);
    expect(store.objects.size).toBe(0);
  });

  it('armazenamento fora do ar: internal, sem registro no Backoffice e sem vazar o motivo', async () => {
    const capture = captureLogger();
    store.failNext(new Error(`AccessDenied para ${API_KEY}`));

    const result = await run(REQUEST, { logger: capture.logger });

    expect(result).toEqual({
      ok: false,
      code: 'internal',
      message: 'Não foi possível guardar a imagem gerada',
    });
    expect(calls).toHaveLength(0);
    expect(capture.output()).toContain('envio da imagem gerada falhou');
    expect(capture.output()).not.toContain(API_KEY);
  });

  it('registro recusado pelo Backoffice: internal, sem o token na resposta nem no log', async () => {
    const capture = captureLogger();
    registerStatus = 422;

    const result = await run(REQUEST, { logger: capture.logger });

    expect(result).toMatchObject({ ok: false, code: 'internal' });
    expect(JSON.stringify(result)).not.toContain(GENERATOR_TOKEN);
    expect(capture.output()).not.toContain(GENERATOR_TOKEN);
  });

  it('envio que não termina no prazo responde internal', async () => {
    const result = await run(REQUEST, {
      upload: () => new Promise(() => undefined),
      uploadTimeoutMs: 10,
    });

    expect(result).toMatchObject({ ok: false, code: 'internal' });
  });

  it('erro inesperado do envio sobe, para virar o 500 relatado', async () => {
    await expect(
      run(REQUEST, { upload: () => Promise.reject(new TypeError('inesperado')) }),
    ).rejects.toThrow(TypeError);
    // A falha conhecida, não.
    const known = await run(REQUEST, {
      upload: () => Promise.reject(new StageError('Registro recusado (500)')),
    });
    expect(known).toMatchObject({ ok: false, code: 'internal' });
  });

  it('os prazos somados ficam abaixo do prazo do cliente do Backoffice', () => {
    expect(
      REGENERATE_RECIPE_TIMEOUT_MS + REGENERATE_IMAGE_TIMEOUT_MS + REGENERATE_UPLOAD_TIMEOUT_MS,
    ).toBeLessThan(GENERATOR_IMAGE_CLIENT_TIMEOUT_MS);
  });
});

describe('regenerateImage com o modelo de imagem em vigor (platform#1275)', () => {
  const FLUX = 'openrouter:black-forest-labs/flux-3-1-image';
  const GEMINI = 'google:gemini-nano-banana-2.1';
  const text = {
    provider: 'anthropic' as const,
    defaultModel: 'anthropic:claude-sonnet-5-5',
    recipeModels: {},
    savedBy: 'admin@orakel.test',
    savedAt: new Date('2026-12-08T12:00:00Z'),
  };
  /** Resolve sem rede: guarda o id pedido e gera o PNG do fixture. */
  function offline() {
    const resolved: string[] = [];
    const resolve = (id: string): ResolvedImageModel => {
      resolved.push(id);
      const fixture = fixtureImageModel();
      return {
        id,
        provider: 'openrouter',
        generate: async (call) => ({ ...(await fixture.generate(call)), modelId: id }),
      };
    };
    return { resolve, resolved };
  }

  it('sem escolha de imagem salva, usa o IMAGE_MODEL da instalação', async () => {
    const { resolve, resolved } = offline();
    const imageModels = settingsImageModel(memorySettingsStore(text), fixtureImageModel(), resolve);

    const result = await run(REQUEST, { imageModels });

    expect(result.ok).toBe(true);
    expect(log.rows[1]?.close).toMatchObject({ outcome: 'succeeded', model: 'fixture' });
    expect(resolved).toEqual([]);
  });

  it('o pedido feito depois de salvar usa o provedor e o modelo novos, com as mesmas dependências', async () => {
    const settings = memorySettingsStore(text);
    const { resolve, resolved } = offline();
    const imageModels = settingsImageModel(settings, fixtureImageModel(), resolve);

    expect((await run(REQUEST, { imageModels })).ok).toBe(true);
    await settings.save({ ...text, image: { provider: 'openrouter', model: FLUX } });
    expect((await run(REQUEST, { imageModels })).ok).toBe(true);

    const images = log.rows.filter((row) => row.open.recipe.id === IMAGE_EXECUTION_REF.id);
    expect(images.map((row) => row.close?.model)).toEqual(['fixture', FLUX]);
    expect(resolved).toEqual([FLUX]);
  });

  it('provedor de imagem em vigor sem chave: erro que o nomeia, execução falha sem custo, nada gravado', async () => {
    const imageModels: ImageModelSource = settingsImageModel(
      memorySettingsStore({ ...text, image: { provider: 'google', model: GEMINI } }),
      fixtureImageModel(),
      (id) => resolveImageModel(id, { openrouter: 'chave-do-openrouter' }),
    );

    const result = await run(REQUEST, { imageModels });

    expect(result).toEqual({
      ok: false,
      code: 'provider_unavailable',
      message: 'O provedor de imagem google está sem chave no motor (IMAGE_API_KEY)',
    });
    expect(log.rows).toHaveLength(2);
    expect(log.rows[1]?.open).toMatchObject({ recipe: IMAGE_EXECUTION_REF, model: GEMINI });
    expect(log.rows[1]?.close).toMatchObject({
      outcome: 'failed',
      reason: 'provider_key_missing',
      usage: null,
      costUsd: null,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(store.objects.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('configuração ilegível: internal, sem abrir a execução de imagem', async () => {
    const imageModels = settingsImageModel(
      { read: () => Promise.reject(new Error('banco fora')) },
      fixtureImageModel(),
      offline().resolve,
    );

    const result = await run(REQUEST, { imageModels });

    expect(result).toEqual({
      ok: false,
      code: 'internal',
      message: 'Não foi possível ler a configuração do provedor de imagem',
    });
    expect(log.rows).toHaveLength(1);
    expect(store.objects.size).toBe(0);
  });
});
