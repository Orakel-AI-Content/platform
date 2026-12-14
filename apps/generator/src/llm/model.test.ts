import { generateText, NoObjectGeneratedError, Output } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { SettingsToSave } from '../settings.ts';
import { memorySettingsStore } from '../testing/memory-settings.ts';
import {
  forAnthropicGrammar,
  modelOrMissingKey,
  openrouterReportedCostUsd,
  ProviderKeyMissingError,
  resolveModel,
  resolveModels,
  settingsModels,
  singleModel,
  type ModelSet,
  type ResolvedModel,
} from './model.ts';

describe('resolveModel', () => {
  it('fixture dispensa a chave', () => {
    const resolved = resolveModel('fixture');
    expect(resolved).toMatchObject({ id: 'fixture', provider: 'fixture' });
    expect(resolved.languageModel).toMatchObject({ provider: 'fixture', modelId: 'fixture' });
  });

  it('anthropic:<modelo> usa a chave recebida', () => {
    const resolved = resolveModel('anthropic:claude-haiku-5-5', { anthropic: 'chave-do-provedor' });
    expect(resolved).toMatchObject({ id: 'anthropic:claude-haiku-5-5', provider: 'anthropic' });
    expect(resolved.languageModel).toMatchObject({ modelId: 'claude-haiku-5-5' });
  });

  it('anthropic sem chave falha sem cair no ANTHROPIC_API_KEY do processo', () => {
    expect(() => resolveModel('anthropic:claude-haiku-5-5')).toThrow(/LLM_API_KEY/);
    expect(() => resolveModel('anthropic:claude-haiku-5-5', { anthropic: '' })).toThrow(
      /LLM_API_KEY/,
    );
  });

  it('escolhe a chave pelo provedor do modelo: a de outro provedor não serve', () => {
    const others = { openai: 'chave-da-openai', openrouter: 'chave-do-openrouter' };
    expect(() => resolveModel('anthropic:claude-haiku-5-5', others)).toThrow(
      ProviderKeyMissingError,
    );
  });

  it.each([
    ['anthropic:claude-haiku-5-5', 'anthropic', 'LLM_API_KEY'],
    ['openai:gpt-x', 'openai', 'OPENAI_API_KEY'],
    ['openrouter:fornecedor/modelo-x', 'openrouter', 'OPENROUTER_API_KEY'],
  ] as const)('%s sem chave: o erro leva o provedor e o modelo', (id, provider, variable) => {
    let thrown: unknown;
    try {
      resolveModel(id, {});
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ProviderKeyMissingError);
    expect(thrown).toMatchObject({ provider, modelId: id });
    expect((thrown as Error).message).toContain(provider);
    expect((thrown as Error).message).toContain(variable);
  });

  it('openai:<modelo> usa a chave recebida', () => {
    const resolved = resolveModel('openai:gpt-x', { openai: 'chave-da-openai' });
    expect(resolved).toMatchObject({ id: 'openai:gpt-x', provider: 'openai' });
    expect(resolved.languageModel).toMatchObject({ modelId: 'gpt-x' });
  });

  it('openai sem chave falha sem cair no OPENAI_API_KEY do processo', () => {
    vi.stubEnv('OPENAI_API_KEY', 'chave-do-processo');
    try {
      expect(() => resolveModel('openai:gpt-x', { anthropic: 'chave' })).toThrow(
        ProviderKeyMissingError,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(['gemini:modelo-x', 'anthropic:', 'anthropic', 'openai:', 'openrouter:', 'openrouter'])(
    'recusa %s',
    (id) => {
      const keys = { anthropic: 'chave', openai: 'chave', openrouter: 'chave' };
      expect(() => resolveModel(id, keys)).toThrow(/não suportado/);
    },
  );
});

describe('resolveModel com o OpenRouter', () => {
  const KEY = 'sk-or-chave-do-openrouter';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['openrouter:fornecedor/modelo-x', 'fornecedor/modelo-x'],
    ['openrouter:fornecedor/modelo-x.1:variante', 'fornecedor/modelo-x.1:variante'],
  ])('%s: o modelo vai inteiro, separado só no primeiro dois-pontos', (id, model) => {
    const resolved = resolveModel(id, { openrouter: KEY });
    expect(resolved).toMatchObject({ id, provider: 'openrouter' });
    expect(resolved.languageModel).toMatchObject({ modelId: model });
  });

  it('a chave da Anthropic não serve ao OpenRouter', () => {
    expect(() => resolveModel('openrouter:fornecedor/modelo-x', { anthropic: 'chave' })).toThrow(
      ProviderKeyMissingError,
    );
  });

  it('chama o provedor com a chave recebida e o modelo sem corte', async () => {
    const requests: {
      url: string;
      authorization: string | null;
      model: unknown;
      usage: unknown;
    }[] = [];
    const api: typeof fetch = (input, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        model?: unknown;
        usage?: unknown;
      };
      requests.push({
        url: input instanceof Request ? input.url : String(input),
        authorization: new Headers(init?.headers).get('authorization'),
        model: body.model,
        usage: body.usage,
      });
      return Promise.resolve(
        Response.json({
          id: 'gen-1',
          object: 'chat.completion',
          created: 1,
          model: 'fornecedor/modelo-x.1',
          choices: [
            { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Olá.' } },
          ],
          usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18, cost: 0.0042 },
        }),
      );
    };
    vi.stubGlobal('fetch', api);

    const { languageModel } = resolveModel('openrouter:fornecedor/modelo-x.1:variante', {
      openrouter: KEY,
    });
    const result = await generateText({ model: languageModel, prompt: 'Oi', maxRetries: 0 });

    expect(requests).toEqual([
      {
        url: 'https://openrouter.ai/api/v1/chat/completions',
        authorization: `Bearer ${KEY}`,
        model: 'fornecedor/modelo-x.1:variante',
        // O custo da chamada é pedido em todo pedido (platform#1271).
        usage: { include: true },
      },
    ]);
    expect(result.text).toBe('Olá.');
    expect(result.response.modelId).toBe('fornecedor/modelo-x.1');
    expect(result.usage).toMatchObject({ inputTokens: 11, outputTokens: 7 });
    expect(resolveModel('openrouter:fornecedor/modelo-x', { openrouter: KEY })).toHaveProperty(
      'reportedCostUsd',
      openrouterReportedCostUsd,
    );
    expect(openrouterReportedCostUsd(result.steps)).toBe(0.0042);
  });

  it('pede a saída estruturada sem o modo estrito, que recusa campo opcional', async () => {
    const formats: unknown[] = [];
    const api: typeof fetch = (_input, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        response_format?: unknown;
      };
      formats.push(body.response_format);
      return Promise.resolve(
        Response.json({
          id: 'gen-2',
          object: 'chat.completion',
          created: 1,
          model: 'fornecedor/modelo-x',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: '{"titulo":"Olá"}' },
            },
          ],
          usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
        }),
      );
    };
    vi.stubGlobal('fetch', api);

    const { languageModel } = resolveModel('openrouter:fornecedor/modelo-x', { openrouter: KEY });
    const result = await generateText({
      model: languageModel,
      prompt: 'Oi',
      maxRetries: 0,
      output: Output.object({
        schema: z.object({ titulo: z.string(), nota: z.string().optional() }),
        name: 'saida',
      }),
    });

    expect(formats).toEqual([
      {
        type: 'json_schema',
        json_schema: expect.objectContaining({ name: 'saida', strict: false }) as unknown,
      },
    ]);
    expect(result.output).toEqual({ titulo: 'Olá' });
  });

  // A saída estruturada da Anthropic, para onde o OpenRouter encaminha os modelos Claude, recusa
  // `oneOf` (platform#1302). A união fica aninhada, como nos blocos das receitas de escrita.
  const blocksSchema = z.object({
    blocos: z.array(
      z.discriminatedUnion('tipo', [
        z.object({ tipo: z.literal('texto'), texto: z.string() }),
        z.object({ tipo: z.literal('lista'), itens: z.array(z.string()) }),
      ]),
    ),
  });

  function stubStructuredReply(content: string): unknown[] {
    const formats: unknown[] = [];
    const api: typeof fetch = (_input, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        response_format?: unknown;
      };
      formats.push(body.response_format);
      return Promise.resolve(
        Response.json({
          id: 'gen-3',
          object: 'chat.completion',
          created: 1,
          model: 'fornecedor/modelo-x',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
          usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
        }),
      );
    };
    vi.stubGlobal('fetch', api);
    return formats;
  }

  it('manda o schema da união discriminada com anyOf no lugar de oneOf', async () => {
    const formats = stubStructuredReply('{"blocos":[{"tipo":"texto","texto":"Olá"}]}');

    const { languageModel } = resolveModel('openrouter:fornecedor/modelo-x', { openrouter: KEY });
    const result = await generateText({
      model: languageModel,
      prompt: 'Oi',
      maxRetries: 0,
      output: Output.object({ schema: blocksSchema, name: 'saida' }),
    });

    expect(formats).toHaveLength(1);
    const sent = JSON.stringify(formats[0]);
    expect(sent).not.toContain('"oneOf"');
    expect(sent).toContain('"anyOf"');
    // O resto do pedido segue como era: o nome e o modo estrito desligado.
    expect(formats[0]).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'saida', strict: false },
    });
    expect(result.output).toEqual({ blocos: [{ tipo: 'texto', texto: 'Olá' }] });
  });

  it('manda o schema sem as restrições que a Anthropic recusa e com objetos fechados', async () => {
    const formats = stubStructuredReply('{"titulo":"Olá","itens":["a","b"],"nota":3}');
    const schema = z.object({
      titulo: z.string().min(1).max(80),
      itens: z.array(z.string()).min(2).max(5),
      vazio: z.array(z.string()).min(1).optional(),
      nota: z.number().int().min(1).max(5),
    });

    const { languageModel } = resolveModel('openrouter:fornecedor/modelo-x', { openrouter: KEY });
    await generateText({
      model: languageModel,
      prompt: 'Oi',
      maxRetries: 0,
      output: Output.object({ schema, name: 'saida' }),
    });

    const sent = JSON.stringify(formats[0]);
    for (const keyword of ['minLength', 'maxLength', 'maxItems', 'minimum', 'maximum']) {
      expect(sent).not.toContain(`"${keyword}"`);
    }
    expect(sent).not.toContain('"minItems":2');
    expect(sent).toContain('"minItems":1');
    expect(sent).toContain('"additionalProperties":false');
  });

  it('a limpeza não confunde propriedade com palavra-chave nem mexe em dado', () => {
    expect(
      forAnthropicGrammar({
        type: 'object',
        properties: { minLength: { type: 'string', minLength: 1 } },
        required: ['minLength'],
        additionalProperties: true,
        oneOf: [{ const: { maxItems: 3 } }],
      }),
    ).toEqual({
      type: 'object',
      properties: { minLength: { type: 'string' } },
      required: ['minLength'],
      additionalProperties: true,
      anyOf: [{ const: { maxItems: 3 } }],
    });
  });

  it('a resposta que viola a união é recusada pelo schema original', async () => {
    stubStructuredReply('{"blocos":[{"tipo":"video","url":"https://exemplo.test/v"}]}');

    const { languageModel } = resolveModel('openrouter:fornecedor/modelo-x', { openrouter: KEY });
    const call = generateText({
      model: languageModel,
      prompt: 'Oi',
      maxRetries: 0,
      output: Output.object({ schema: blocksSchema, name: 'saida' }),
    });

    await expect(call).rejects.toSatisfy((error) => NoObjectGeneratedError.isInstance(error));
  });
});

describe('openrouterReportedCostUsd', () => {
  const step = (cost?: unknown) => ({
    providerMetadata: { openrouter: { usage: cost === undefined ? {} : { cost } } },
  });

  it('soma o custo de todos os passos', () => {
    expect(openrouterReportedCostUsd([step(0.01), step(0.0025)])).toBeCloseTo(0.0125, 12);
  });

  it('zero é valor informado, não ausência', () => {
    expect(openrouterReportedCostUsd([step(0)])).toBe(0);
  });

  it.each([
    ['sem passo nenhum', []],
    ['um passo sem o valor', [step(0.01), step()]],
    ['passo sem dados do provedor', [step(0.01), {}]],
    ['dados de outro provedor', [{ providerMetadata: { anthropic: { usage: { cost: 1 } } } }]],
    ['valor que não é número', [step('0.01')]],
    ['valor negativo', [step(-0.01)]],
    ['valor não finito', [step(Number.POSITIVE_INFINITY)]],
  ])('%s: nulo, para a tabela valer na chamada inteira', (_caso, steps) => {
    expect(openrouterReportedCostUsd(steps)).toBeNull();
  });

  it.each([
    ['fixture', {}],
    ['anthropic:claude-haiku-5-5', { anthropic: 'chave' }],
    ['openai:gpt-6.2-sol', { openai: 'chave' }],
  ])('%s não tem leitor de custo informado: segue pela tabela', (id, keys) => {
    expect(resolveModel(id, keys).reportedCostUsd).toBeUndefined();
  });
});

describe('resolveModels', () => {
  const HAIKU = 'anthropic:claude-haiku-5-5';

  it('a receita do mapa usa o modelo dela; a que ele não cita, o padrão', async () => {
    const models = resolveModels('fixture', { example: HAIKU }, { anthropic: 'chave-do-provedor' });
    expect(models.default.id).toBe('fixture');
    expect((await models.forRecipe('example')).id).toBe(HAIKU);
    expect((await models.forRecipe('outra')).id).toBe('fixture');
  });

  it('sem mapa, toda receita usa o padrão', async () => {
    const models = resolveModels(HAIKU, {}, { anthropic: 'chave-do-provedor' });
    expect(await models.forRecipe('example')).toBe(models.default);
  });

  it('resolve uma vez o modelo repetido', async () => {
    const models = resolveModels(HAIKU, { example: HAIKU }, { anthropic: 'chave-do-provedor' });
    expect(await models.forRecipe('example')).toBe(models.default);
  });

  it('modelo do mapa sem chave falha no boot, não na chamada', () => {
    expect(() => resolveModels('fixture', { example: HAIKU })).toThrow(/LLM_API_KEY/);
  });
});

describe('singleModel', () => {
  it('devolve o mesmo modelo para qualquer receita', async () => {
    const model = resolveModel('fixture');
    const models = singleModel(model);
    expect(models.default).toBe(model);
    expect(await models.forRecipe('example')).toBe(model);
  });
});

describe('settingsModels', () => {
  const HAIKU = 'anthropic:claude-haiku-5-5';
  const SONNET = 'anthropic:claude-sonnet-5-5';
  const OPUS = 'anthropic:claude-opus-5-5';
  const KEY = 'sk-ant-chave-que-nunca-pode-vazar';

  const saved = (changes: Partial<SettingsToSave> = {}): SettingsToSave => ({
    provider: 'anthropic',
    defaultModel: SONNET,
    recipeModels: {},
    savedBy: 'admin@orakel.test',
    savedAt: new Date('2026-12-08T12:00:00Z'),
    ...changes,
  });
  /** Resolve sem rede: o id pedido com o modelo de teste por baixo. */
  const resolve = vi.fn((id: string): ResolvedModel => ({
    ...resolveModel('fixture'),
    id,
    provider: 'anthropic',
  }));
  const installation = () => resolveModels('fixture', { example: 'fixture' });

  it('sem configuração salva, vale a instalação e nada é resolvido', async () => {
    resolve.mockClear();
    const base = resolveModels(HAIKU, { example: SONNET }, { anthropic: KEY });
    const models = settingsModels(memorySettingsStore(), base, resolve);

    expect((await models.forRecipe('example')).id).toBe(SONNET);
    expect((await models.forRecipe('outra')).id).toBe(HAIKU);
    expect(models.default).toBe(base.default);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('com configuração salva, a receita do mapa usa o modelo dela e as demais o padrão salvo', async () => {
    const store = memorySettingsStore(saved({ recipeModels: { example: OPUS } }));
    const models = settingsModels(store, installation(), resolve);

    expect((await models.forRecipe('example')).id).toBe(OPUS);
    expect((await models.forRecipe('outra')).id).toBe(SONNET);
  });

  it('a configuração salva substitui o mapa da instalação por inteiro', async () => {
    const base = resolveModels('fixture', { example: HAIKU }, { anthropic: KEY });
    const models = settingsModels(memorySettingsStore(saved()), base, resolve);

    expect((await models.forRecipe('example')).id).toBe(SONNET);
  });

  it('lê a configuração a cada chamada: a troca vale na seguinte', async () => {
    const store = memorySettingsStore();
    const read = vi.spyOn(store, 'read');
    const models = settingsModels(store, installation(), resolve);

    expect((await models.forRecipe('example')).id).toBe('fixture');
    await store.save(saved());
    expect((await models.forRecipe('example')).id).toBe(SONNET);
    await store.save(saved({ defaultModel: OPUS }));
    expect((await models.forRecipe('example')).id).toBe(OPUS);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('cria uma vez o modelo de cada id, sem deixar de ler a configuração', async () => {
    resolve.mockClear();
    const store = memorySettingsStore(saved());
    const read = vi.spyOn(store, 'read');
    const models = settingsModels(store, installation(), resolve);

    const first = await models.forRecipe('example');
    const second = await models.forRecipe('outra');

    expect(second).toBe(first);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('rejeita quando a configuração não pode ser lida', async () => {
    const store = { read: () => Promise.reject(new Error('banco fora')) };
    const models = settingsModels(store, installation(), resolve);

    await expect(models.forRecipe('example')).rejects.toThrow('banco fora');
  });

  it('rejeita o modelo salvo que não resolve', async () => {
    const models = settingsModels(memorySettingsStore(saved()), installation(), (id) =>
      resolveModel(id, {}),
    );

    await expect(models.forRecipe('example')).rejects.toThrow(/LLM_API_KEY/);
  });
});

describe('modelOrMissingKey', () => {
  it('devolve o modelo em vigor', async () => {
    const model = resolveModel('fixture');
    expect(await modelOrMissingKey(singleModel(model), 'example')).toBe(model);
  });

  it('provedor sem chave: devolve o erro, com o provedor e o modelo', async () => {
    const models: ModelSet = {
      default: resolveModel('fixture'),
      forRecipe: () => Promise.reject(new ProviderKeyMissingError('openai', 'openai:gpt-x')),
    };

    const result = await modelOrMissingKey(models, 'example');

    expect(result).toBeInstanceOf(ProviderKeyMissingError);
    expect(result).toMatchObject({ provider: 'openai', modelId: 'openai:gpt-x' });
  });

  it('outra falha rejeita', async () => {
    const models: ModelSet = {
      default: resolveModel('fixture'),
      forRecipe: () => Promise.reject(new Error('banco fora')),
    };

    await expect(modelOrMissingKey(models, 'example')).rejects.toThrow('banco fora');
  });
});
