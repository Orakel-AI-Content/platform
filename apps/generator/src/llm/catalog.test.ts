import { IMAGE_SETTINGS_PROVIDERS, SETTINGS_PROVIDERS } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LLM_MODEL } from '../env.ts';
import { IMAGE_PRICE_USD, PRICING } from '../pricing.ts';
import {
  IMAGE_MODEL_CATALOG,
  imageProviderAvailability,
  imageProviderStatuses,
  refuseImageChoice,
  isCatalogModel,
  MODEL_CATALOG,
  providerAvailability,
  providerStatuses,
  refuseChoice,
} from './catalog.ts';
import { resolveImageModel } from './image.ts';

const NONE = { anthropic: false, openai: false, openrouter: false };

describe('catálogo de modelos', () => {
  it('todo modelo tem o prefixo do provedor dele e não se repete', () => {
    for (const provider of SETTINGS_PROVIDERS) {
      const models: readonly string[] = MODEL_CATALOG[provider];
      expect(new Set(models).size).toBe(models.length);
      for (const model of models) expect(model.startsWith(`${provider}:`)).toBe(true);
    }
  });

  it('o modelo padrão da instalação está no catálogo da Anthropic, com preço', () => {
    expect(isCatalogModel('anthropic', DEFAULT_LLM_MODEL)).toBe(true);
    expect(PRICING[DEFAULT_LLM_MODEL]).toBeDefined();
  });

  it('a OpenAI tem um conjunto inicial pequeno', () => {
    const models: readonly string[] = MODEL_CATALOG.openai;
    expect(models.length).toBeGreaterThanOrEqual(1);
    expect(models.length).toBeLessThanOrEqual(4);
  });

  it('todo modelo da OpenAI e do OpenRouter tem preço cadastrado', () => {
    const table: Readonly<Record<string, unknown>> = PRICING;
    const unpriced = [...MODEL_CATALOG.openai, ...MODEL_CATALOG.openrouter].filter(
      (model) => table[model] === undefined,
    );
    expect(unpriced).toEqual([]);
  });

  it('o modo simulado e modelo de outro provedor ficam fora', () => {
    expect(isCatalogModel('anthropic', 'fixture')).toBe(false);
    expect(isCatalogModel('openai', DEFAULT_LLM_MODEL)).toBe(false);
  });

  it('o OpenRouter tem um conjunto inicial pequeno, no formato dele', () => {
    const models: readonly string[] = MODEL_CATALOG.openrouter;
    expect(models.length).toBeGreaterThanOrEqual(2);
    expect(models.length).toBeLessThanOrEqual(4);
    for (const model of models) {
      expect(model).toMatch(/^openrouter:[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/);
    }
  });
});

describe('providerAvailability', () => {
  it('a Anthropic fica disponível só com chave', () => {
    expect(providerAvailability({ anthropic: 'sk-ant-chave' }).anthropic).toBe(true);
    expect(providerAvailability({ anthropic: undefined }).anthropic).toBe(false);
    expect(providerAvailability({ anthropic: '' }).anthropic).toBe(false);
    expect(providerAvailability({})).toEqual(NONE);
  });

  it('a OpenAI fica disponível só com chave', () => {
    expect(providerAvailability({ openai: 'sk-chave' })).toEqual({ ...NONE, openai: true });
    expect(providerAvailability({ openai: '' }).openai).toBe(false);
    expect(providerAvailability({ anthropic: 'sk-ant-chave' }).openai).toBe(false);
  });

  it('o OpenRouter fica disponível só com a chave dele', () => {
    expect(providerAvailability({ openrouter: 'sk-or-chave' })).toEqual({
      ...NONE,
      openrouter: true,
    });
    expect(providerAvailability({ openrouter: '' }).openrouter).toBe(false);
    expect(providerAvailability({ anthropic: 'sk-ant-chave' }).openrouter).toBe(false);
  });
});

describe('providerStatuses', () => {
  it('devolve os três provedores na ordem do contrato, com a disponibilidade', () => {
    const statuses = providerStatuses({ ...NONE, anthropic: true });
    expect(statuses.map((status) => status.id)).toEqual([...SETTINGS_PROVIDERS]);
    expect(statuses.map((status) => status.available)).toEqual([true, false, false]);
  });

  it('traz o preço cadastrado, ou nulo quando o modelo não tem preço', () => {
    const [anthropic] = providerStatuses(NONE);
    expect(anthropic?.models.find((model) => model.id === DEFAULT_LLM_MODEL)?.price).toEqual({
      inputUsdPerMillion: PRICING[DEFAULT_LLM_MODEL].input,
      outputUsdPerMillion: PRICING[DEFAULT_LLM_MODEL].output,
    });
    const unpriced = anthropic?.models.filter((model) => model.price === null) ?? [];
    expect(unpriced.length).toBeGreaterThan(0);
  });

  it('traz o preço de entrada e de saída de todo modelo da OpenAI e do OpenRouter', () => {
    const [, openai, openrouter] = providerStatuses(NONE);
    expect(openai?.models).toEqual(
      MODEL_CATALOG.openai.map((id) => ({
        id,
        price: { inputUsdPerMillion: PRICING[id].input, outputUsdPerMillion: PRICING[id].output },
      })),
    );
    expect(openrouter?.models).toEqual(
      MODEL_CATALOG.openrouter.map((id) => ({
        id,
        price: { inputUsdPerMillion: PRICING[id].input, outputUsdPerMillion: PRICING[id].output },
      })),
    );
  });

  it('usa a tabela e o catálogo recebidos', () => {
    const statuses = providerStatuses(
      NONE,
      { 'openai:modelo-a': { input: 1, output: 2 } },
      { anthropic: [], openai: ['openai:modelo-a', 'openai:modelo-b'], openrouter: [] },
    );
    expect(statuses[1]?.models).toEqual([
      { id: 'openai:modelo-a', price: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } },
      { id: 'openai:modelo-b', price: null },
    ]);
  });
});

describe('escolha de provedor e modelo', () => {
  const ANTHROPIC = { ...NONE, anthropic: true };

  it('vale com o provedor disponível e o modelo no catálogo dele', () => {
    expect(refuseChoice(ANTHROPIC, 'anthropic', DEFAULT_LLM_MODEL)).toBeNull();
  });

  it('o provedor indisponível é recusado antes de o catálogo ser consultado', () => {
    expect(refuseChoice(ANTHROPIC, 'openai', 'openai:qualquer')).toBe('provider_unavailable');
    expect(refuseChoice(NONE, 'anthropic', DEFAULT_LLM_MODEL)).toBe('provider_unavailable');
  });

  it('modelo fora do catálogo do provedor disponível é recusado', () => {
    expect(refuseChoice(ANTHROPIC, 'anthropic', 'anthropic:inexistente')).toBe(
      'model_not_in_catalog',
    );
  });
});

describe('catálogo de imagem', () => {
  const NO_IMAGE = { openrouter: false, google: false };
  const GEMINI = 'openrouter:google/gemini-nano-banana-2.1';

  it('todo modelo tem o prefixo do provedor dele, não se repete e o motor sabe gerar com ele', () => {
    for (const provider of IMAGE_SETTINGS_PROVIDERS) {
      const models: readonly string[] = IMAGE_MODEL_CATALOG[provider];
      expect(models.length).toBeGreaterThan(0);
      expect(new Set(models).size).toBe(models.length);
      for (const model of models) {
        expect(model.startsWith(`${provider}:`)).toBe(true);
        expect(resolveImageModel(model, { google: 'chave', openrouter: 'chave' }).id).toBe(model);
      }
    }
  });

  it('o OpenRouter fica disponível com a chave dele, e o Google com a dele', () => {
    expect(imageProviderAvailability({})).toEqual(NO_IMAGE);
    expect(imageProviderAvailability({ openrouter: '', google: undefined })).toEqual(NO_IMAGE);
    expect(imageProviderAvailability({ openrouter: 'sk-or-chave' })).toEqual({
      openrouter: true,
      google: false,
    });
    expect(imageProviderAvailability({ google: 'chave-do-google' })).toEqual({
      openrouter: false,
      google: true,
    });
  });

  it('devolve os dois provedores na ordem do contrato, com o preço por imagem da tabela', () => {
    const statuses = imageProviderStatuses({ openrouter: true, google: false });
    expect(statuses.map((status) => status.id)).toEqual([...IMAGE_SETTINGS_PROVIDERS]);
    expect(statuses.map((status) => status.available)).toEqual([true, false]);
    expect(statuses[0]?.models).toContainEqual({
      id: GEMINI,
      price: { usdPerImage: IMAGE_PRICE_USD[GEMINI] },
    });
  });

  it('modelo sem preço na tabela sai com preço nulo', () => {
    const statuses = imageProviderStatuses(
      NO_IMAGE,
      { 'google:modelo-a': 0.5 },
      { openrouter: ['openrouter:x/sem-preco'], google: ['google:modelo-a'] },
    );
    expect(statuses[0]?.models).toEqual([{ id: 'openrouter:x/sem-preco', price: null }]);
    expect(statuses[1]?.models).toEqual([{ id: 'google:modelo-a', price: { usdPerImage: 0.5 } }]);
  });

  it('recusa o provedor sem chave antes do catálogo, e o modelo fora da lista dele', () => {
    const OPENROUTER = { openrouter: true, google: false };
    expect(refuseImageChoice(OPENROUTER, 'openrouter', GEMINI)).toBeNull();
    expect(refuseImageChoice(OPENROUTER, 'google', 'google:gemini-nano-banana-2.1')).toBe(
      'provider_unavailable',
    );
    expect(refuseImageChoice(OPENROUTER, 'openrouter', 'google:gemini-nano-banana-2.1')).toBe(
      'model_not_in_catalog',
    );
    expect(refuseImageChoice(OPENROUTER, 'openrouter', 'fixture')).toBe('model_not_in_catalog');
  });
});
