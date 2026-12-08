import { Writable } from 'node:stream';
import { SettingsResponseSchema, type ImageChoice } from '@orakel/generator-contract';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LLM_MODEL } from '../env.ts';
import { imageProviderAvailability, MODEL_CATALOG, providerAvailability } from '../llm/catalog.ts';
import { IMAGE_PRICE_USD, PRICING } from '../pricing.ts';
import { exampleRecipe } from '../recipes/example.ts';
import { memorySettingsStore } from '../testing/memory-settings.ts';
import { readSettings, saveSettings, type SettingsContext } from './settings.ts';

const UNPRICED = 'anthropic:claude-sonnet-5-5';
const NOW = new Date('2026-12-08T12:00:00.000Z');
const IMAGE_MODEL = 'google:gemini-nano-banana-2.1';
const GEMINI = 'openrouter:google/gemini-nano-banana-2.1';
const FLUX = 'openrouter:black-forest-labs/flux-3-1-image';
const INSTALLATION_IMAGE = { origin: 'installation', provider: 'google', model: IMAGE_MODEL };
const image: ImageChoice = { provider: 'openrouter', model: FLUX };

function context(overrides: Partial<SettingsContext> = {}): SettingsContext {
  return {
    store: memorySettingsStore(),
    installation: { defaultModel: DEFAULT_LLM_MODEL, recipeModels: {}, imageModel: IMAGE_MODEL },
    availability: providerAvailability({ anthropic: 'sk-ant-chave' }),
    imageAvailability: imageProviderAvailability({ openrouter: 'sk-or-chave' }),
    ...overrides,
  };
}

const choice = {
  provider: 'anthropic',
  defaultModel: UNPRICED,
  recipeModels: { [exampleRecipe.id]: DEFAULT_LLM_MODEL },
  savedBy: 'admin@exemplo.com',
};

function capture() {
  let output = '';
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      output += chunk.toString();
      done();
    },
  });
  return { logger: pino({ level: 'trace' }, stream), output: () => output };
}

describe('readSettings', () => {
  it('sem nada salvo, devolve LLM_MODEL e LLM_RECIPE_MODELS com a origem instalação', async () => {
    const result = await readSettings(
      context({
        installation: {
          defaultModel: DEFAULT_LLM_MODEL,
          recipeModels: { [exampleRecipe.id]: 'fixture' },
          imageModel: IMAGE_MODEL,
        },
      }),
    );
    expect(result.ok && result.value.current).toEqual({
      origin: 'installation',
      provider: 'anthropic',
      defaultModel: DEFAULT_LLM_MODEL,
      recipeModels: { [exampleRecipe.id]: 'fixture' },
      image: INSTALLATION_IMAGE,
    });
  });

  it('devolve o modelo da instalação mesmo fora do catálogo', async () => {
    const result = await readSettings(
      context({
        installation: {
          defaultModel: 'anthropic:modelo-fora-do-catalogo',
          recipeModels: {},
          imageModel: IMAGE_MODEL,
        },
      }),
    );
    expect(result.ok && result.value.current).toMatchObject({
      origin: 'installation',
      provider: 'anthropic',
      defaultModel: 'anthropic:modelo-fora-do-catalogo',
    });
  });

  it('em fixture, o provedor da instalação é fixture', async () => {
    const result = await readSettings(
      context({
        installation: { defaultModel: 'fixture', recipeModels: {}, imageModel: 'fixture' },
      }),
    );
    expect(result.ok && result.value.current).toMatchObject({
      origin: 'installation',
      provider: 'fixture',
      defaultModel: 'fixture',
    });
  });

  it('com configuração salva, devolve a escolha, quem salvou e quando', async () => {
    const store = memorySettingsStore({
      provider: 'anthropic',
      defaultModel: UNPRICED,
      recipeModels: { [exampleRecipe.id]: DEFAULT_LLM_MODEL },
      savedBy: 'admin@exemplo.com',
      savedAt: NOW,
    });
    const result = await readSettings(context({ store }));
    expect(result.ok && result.value.current).toEqual({
      origin: 'saved',
      provider: 'anthropic',
      defaultModel: UNPRICED,
      recipeModels: { [exampleRecipe.id]: DEFAULT_LLM_MODEL },
      image: INSTALLATION_IMAGE,
      savedBy: 'admin@exemplo.com',
      savedAt: NOW.toISOString(),
    });
  });

  it('sem escolha de imagem salva, devolve o IMAGE_MODEL da instalação, mesmo sendo fixture', async () => {
    const result = await readSettings(
      context({
        installation: { defaultModel: DEFAULT_LLM_MODEL, recipeModels: {}, imageModel: 'fixture' },
      }),
    );
    expect(result.ok && result.value.current.image).toEqual({
      origin: 'installation',
      provider: 'fixture',
      model: 'fixture',
    });
  });

  it('o IMAGE_MODEL do OpenRouter sai com o provedor dele e o modelo inteiro', async () => {
    const result = await readSettings(
      context({
        installation: { defaultModel: DEFAULT_LLM_MODEL, recipeModels: {}, imageModel: GEMINI },
      }),
    );
    expect(result.ok && result.value.current.image).toEqual({
      origin: 'installation',
      provider: 'openrouter',
      model: GEMINI,
    });
  });

  it('com a escolha de imagem salva, devolve a salva', async () => {
    const store = memorySettingsStore({
      provider: 'anthropic',
      defaultModel: UNPRICED,
      recipeModels: {},
      image,
      savedBy: 'admin@exemplo.com',
      savedAt: NOW,
    });
    const result = await readSettings(context({ store }));
    expect(result.ok && result.value.current).toMatchObject({
      origin: 'saved',
      image: { origin: 'saved', ...image },
      savedBy: 'admin@exemplo.com',
      savedAt: NOW.toISOString(),
    });
  });

  it('devolve os dois provedores de imagem, com a disponibilidade e o preço por imagem ou nulo', async () => {
    const result = await readSettings(context());
    if (!result.ok) throw new Error('esperava a leitura');
    expect(result.value.imageProviders).toEqual([
      {
        id: 'openrouter',
        available: true,
        models: [
          { id: GEMINI, price: { usdPerImage: IMAGE_PRICE_USD[GEMINI] } },
          { id: FLUX, price: { usdPerImage: IMAGE_PRICE_USD[FLUX] } },
        ],
      },
      {
        id: 'google',
        available: false,
        models: [{ id: IMAGE_MODEL, price: { usdPerImage: IMAGE_PRICE_USD[IMAGE_MODEL] } }],
      },
    ]);
  });

  it.each([
    [{}, [false, false]],
    [{ openrouter: 'sk-or-chave' }, [true, false]],
    [{ google: 'chave-do-google' }, [false, true]],
  ])('a disponibilidade de imagem segue a chave de cada provedor: %j', async (keys, expected) => {
    const result = await readSettings(
      context({ imageAvailability: imageProviderAvailability(keys) }),
    );
    expect(result.ok && result.value.imageProviders.map((provider) => provider.available)).toEqual(
      expected,
    );
  });

  it('devolve os três provedores, com a disponibilidade e os modelos com preço ou sem', async () => {
    const result = await readSettings(context());
    if (!result.ok) throw new Error('esperava a leitura');
    expect(SettingsResponseSchema.parse(result.value)).toEqual(result.value);
    const [anthropic, openai, openrouter] = result.value.providers;
    expect(anthropic).toMatchObject({ id: 'anthropic', available: true });
    expect(openai).toEqual({
      id: 'openai',
      available: false,
      models: MODEL_CATALOG.openai.map((id) => ({
        id,
        price: { inputUsdPerMillion: PRICING[id].input, outputUsdPerMillion: PRICING[id].output },
      })),
    });
    expect(openrouter).toEqual({
      id: 'openrouter',
      available: false,
      models: MODEL_CATALOG.openrouter.map((id) => ({
        id,
        price: { inputUsdPerMillion: PRICING[id].input, outputUsdPerMillion: PRICING[id].output },
      })),
    });
    expect(anthropic?.models).toContainEqual({
      id: DEFAULT_LLM_MODEL,
      price: {
        inputUsdPerMillion: PRICING[DEFAULT_LLM_MODEL].input,
        outputUsdPerMillion: PRICING[DEFAULT_LLM_MODEL].output,
      },
    });
    expect(anthropic?.models).toContainEqual({ id: UNPRICED, price: null });
  });

  it('o OpenRouter sai disponível com OPENROUTER_API_KEY e indisponível sem ela', async () => {
    const available = async (keys: Parameters<typeof providerAvailability>[0]) => {
      const result = await readSettings(context({ availability: providerAvailability(keys) }));
      if (!result.ok) throw new Error('esperava a leitura');
      return result.value.providers.find((provider) => provider.id === 'openrouter')?.available;
    };
    expect(await available({ openrouter: 'sk-or-chave' })).toBe(true);
    expect(await available({ anthropic: 'sk-ant-chave' })).toBe(false);
    expect(await available({ openrouter: '' })).toBe(false);
  });

  it('sem LLM_API_KEY, nenhum provedor sai disponível', async () => {
    const result = await readSettings(context({ availability: providerAvailability({}) }));
    expect(result.ok && result.value.providers.map((provider) => provider.available)).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe('saveSettings', () => {
  it('grava a escolha válida e devolve a configuração nova, com autor e data', async () => {
    const store = memorySettingsStore();
    const ctx = context({ store });
    const result = await saveSettings(ctx, choice, { now: () => NOW });
    const saved = {
      origin: 'saved',
      provider: 'anthropic',
      defaultModel: UNPRICED,
      recipeModels: { [exampleRecipe.id]: DEFAULT_LLM_MODEL },
      image: INSTALLATION_IMAGE,
      savedBy: 'admin@exemplo.com',
      savedAt: NOW.toISOString(),
    };
    expect(result.ok && result.value.current).toEqual(saved);
    expect(store.saved).toEqual({ ...choice, image: null, savedAt: NOW });

    const read = await readSettings(ctx);
    expect(read.ok && read.value.current).toEqual(saved);
  });

  it('grava o OpenRouter com modelos do catálogo dele', async () => {
    const [first, second] = MODEL_CATALOG.openrouter;
    const store = memorySettingsStore();
    const ctx = context({
      store,
      availability: providerAvailability({ openrouter: 'sk-or-chave' }),
    });
    const result = await saveSettings(ctx, {
      provider: 'openrouter',
      defaultModel: first,
      recipeModels: { [exampleRecipe.id]: second },
      savedBy: 'admin@exemplo.com',
    });
    expect(result.ok && result.value.current).toMatchObject({
      origin: 'saved',
      provider: 'openrouter',
      defaultModel: first,
      recipeModels: { [exampleRecipe.id]: second },
    });
    expect(store.saves).toBe(1);
  });

  it('sem OPENROUTER_API_KEY, recusa o OpenRouter como indisponível, sem gravar', async () => {
    const store = memorySettingsStore();
    const result = await saveSettings(context({ store }), {
      provider: 'openrouter',
      defaultModel: MODEL_CATALOG.openrouter[0],
      recipeModels: {},
      savedBy: 'admin@exemplo.com',
    });
    expect(result).toEqual({
      ok: false,
      code: 'bad_request',
      message: 'Provedor indisponível: openrouter',
    });
    expect(store.saves).toBe(0);
  });

  it('a segunda gravação substitui a primeira inteira', async () => {
    const store = memorySettingsStore();
    const ctx = context({ store });
    await saveSettings(ctx, choice);
    const result = await saveSettings(ctx, {
      provider: 'anthropic',
      defaultModel: DEFAULT_LLM_MODEL,
      recipeModels: {},
      savedBy: 'outra@exemplo.com',
    });
    expect(result.ok && result.value.current).toMatchObject({
      defaultModel: DEFAULT_LLM_MODEL,
      recipeModels: {},
      savedBy: 'outra@exemplo.com',
    });
    expect(store.saves).toBe(2);
  });

  it('grava a escolha de imagem válida e a devolve, com quem salvou e quando', async () => {
    const store = memorySettingsStore();
    const ctx = context({ store });
    const result = await saveSettings(ctx, { ...choice, image }, { now: () => NOW });
    const saved = {
      origin: 'saved',
      image: { origin: 'saved', ...image },
      savedBy: 'admin@exemplo.com',
      savedAt: NOW.toISOString(),
    };
    expect(result.ok && result.value.current).toMatchObject(saved);
    expect(store.saved).toEqual({ ...choice, image, savedAt: NOW });

    const read = await readSettings(ctx);
    expect(read.ok && read.value.current).toMatchObject(saved);
  });

  it('o pedido sem imagem é aceito e não apaga a escolha de imagem já salva', async () => {
    const store = memorySettingsStore();
    const ctx = context({ store });
    await saveSettings(ctx, { ...choice, image });
    const result = await saveSettings(ctx, { ...choice, defaultModel: DEFAULT_LLM_MODEL });
    expect(result.ok && result.value.current).toMatchObject({
      defaultModel: DEFAULT_LLM_MODEL,
      image: { origin: 'saved', ...image },
    });
    expect(store.saved?.image).toEqual(image);
    expect(store.saves).toBe(2);
  });

  it.each([
    ['provedor de imagem sem chave', { provider: 'google', model: IMAGE_MODEL }, 'indisponível'],
    [
      'modelo de imagem fora da lista',
      { provider: 'openrouter', model: 'sk-or-v1-segredo' },
      'fora do catálogo',
    ],
    [
      'modelo de imagem de outro provedor',
      { provider: 'openrouter', model: IMAGE_MODEL },
      'fora do catálogo',
    ],
    [
      'fixture como modelo de imagem',
      { provider: 'openrouter', model: 'fixture' },
      'fora do catálogo',
    ],
    [
      'provedor de imagem desconhecido',
      { provider: 'anthropic', model: 'sk-or-v1-segredo' },
      'Corpo inválido',
    ],
  ])('recusa %s com bad_request, sem gravar nem repetir o valor', async (_, refused, message) => {
    const store = memorySettingsStore();
    const ctx = context({ store });
    await saveSettings(ctx, { ...choice, image });
    const result = await saveSettings(ctx, { ...choice, image: refused });
    expect(result).toMatchObject({ ok: false, code: 'bad_request' });
    expect(!result.ok && result.message).toContain(message);
    expect(!result.ok && result.message).not.toContain(refused.model);
    expect(store.saves).toBe(1);
    expect(store.saved?.image).toEqual(image);
  });

  it.each([
    ['corpo que não é objeto', 'texto', 'Corpo inválido'],
    ['sem quem salvou', { ...choice, savedBy: undefined }, 'Corpo inválido'],
    ['provedor desconhecido', { ...choice, provider: 'fixture' }, 'Corpo inválido'],
    ['provedor sem chave', { ...choice, provider: 'openai' }, 'Provedor indisponível'],
    ['modelo padrão fora do catálogo', { ...choice, defaultModel: 'fixture' }, 'fora do catálogo'],
    [
      'modelo de receita fora do catálogo',
      { ...choice, recipeModels: { [exampleRecipe.id]: 'anthropic:modelo-inexistente' } },
      'fora do catálogo',
    ],
    [
      'modelo de receita de outro provedor',
      { ...choice, recipeModels: { [exampleRecipe.id]: 'openai:gpt' } },
      'fora do catálogo',
    ],
    [
      'receita fora do registro',
      { ...choice, recipeModels: { 'receita-inexistente': DEFAULT_LLM_MODEL } },
      'Receita fora do registro',
    ],
  ])('recusa %s com bad_request, sem gravar', async (_, body, message) => {
    const store = memorySettingsStore();
    const result = await saveSettings(context({ store }), body);
    expect(result).toMatchObject({ ok: false, code: 'bad_request' });
    expect(!result.ok && result.message).toContain(message);
    expect(store.saves).toBe(0);
  });

  it('sem LLM_API_KEY, recusa a Anthropic como indisponível, sem gravar', async () => {
    const store = memorySettingsStore();
    const result = await saveSettings(
      context({ store, availability: providerAvailability({}) }),
      choice,
    );
    expect(result).toEqual({
      ok: false,
      code: 'bad_request',
      message: 'Provedor indisponível: anthropic',
    });
    expect(store.saves).toBe(0);
  });

  it('loga a escolha salva sem o e-mail de quem salvou', async () => {
    const { logger, output } = capture();
    await saveSettings(context(), choice, { logger });
    expect(output()).toContain('configuração do provedor de IA salva');
    expect(output()).toContain(UNPRICED);
    expect(output()).not.toContain('admin@exemplo.com');
  });

  it('nenhuma chave aparece na resposta, na linha gravada nem no log', async () => {
    const keys = ['sk-ant-chave-secreta', 'sk-or-chave-secreta', 'chave-secreta-do-google'];
    const [anthropic, openrouter, google] = keys;
    const { logger, output } = capture();
    const store = memorySettingsStore();
    const result = await saveSettings(
      context({
        store,
        availability: providerAvailability({ anthropic, openrouter }),
        imageAvailability: imageProviderAvailability({ openrouter, google }),
      }),
      { ...choice, image },
      { logger },
    );
    expect(result.ok).toBe(true);
    const seen = JSON.stringify(result) + JSON.stringify(store.saved) + output();
    for (const key of keys) expect(seen).not.toContain(key);
  });
});
