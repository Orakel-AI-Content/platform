// Catálogo de modelos do motor (workspace#200): a lista fechada do que a configuração do provedor
// de IA pode escolher, por provedor, no formato do LLM_MODEL (`<provedor>:<modelo>`). Versionado no
// código e alterado por PR. Fica à parte do PRICING de propósito: um modelo pode estar aqui sem
// preço cadastrado, e a resposta o marca como "sem preço" (price nulo), que não é custo zero.
//
// Um provedor só conta como disponível com chave no ambiente e implementação no motor. Hoje o
// motor gera com a Anthropic, a OpenAI e o OpenRouter (llm/model.ts; workspace#201). Os modelos
// da OpenAI e do OpenRouter são um conjunto inicial, ainda sem preço: a lista definitiva e os
// preços saem das rodadas reais (workspace#203).
//
// O catálogo de imagem (workspace#205) é outro, mais abaixo: outros provedores, e o preço é por
// imagem. Nele o identificador é o do IMAGE_MODEL, e os dois provedores já geram (llm/image.ts).

import {
  IMAGE_SETTINGS_PROVIDERS,
  SETTINGS_PROVIDERS,
  type ImageProviderStatus,
  type ImageSettingsProvider,
  type ProviderStatus,
  type SettingsProvider,
} from '@orakel/generator-contract';
import { DEFAULT_LLM_MODEL } from '../env.ts';
import { IMAGE_PRICE_USD, PRICING, type ImagePricingTable, type PricingTable } from '../pricing.ts';

export type ModelCatalog = Readonly<Record<SettingsProvider, readonly string[]>>;

export const MODEL_CATALOG = {
  // https://platform.claude.com/docs/en/models/overview, consultado em 2026-12-08.
  anthropic: [DEFAULT_LLM_MODEL, 'anthropic:claude-sonnet-5-5', 'anthropic:claude-opus-5-5'],
  // https://developers.openai.com/api/docs/models, consultado em 2026-12-08.
  openai: ['openai:gpt-6.2-astra', 'openai:gpt-6.2-sol', 'openai:gpt-6-luna'],
  // Todos aceitam saída estruturada. https://openrouter.ai/models, consultado em 2026-12-08.
  openrouter: [
    'openrouter:anthropic/claude-haiku-5.5',
    'openrouter:openai/gpt-6.2-sol',
    'openrouter:google/gemini-4-hydrogen',
  ],
} as const satisfies ModelCatalog;

/** Provedores com que o motor sabe gerar (llm/model.ts). */
const IMPLEMENTED: ReadonlySet<SettingsProvider> = new Set(['anthropic', 'openai', 'openrouter']);

export type ProviderAvailability = Readonly<Record<SettingsProvider, boolean>>;

/**
 * Disponibilidade de cada provedor, calculada no boot a partir das chaves do ambiente. Devolve só
 * booleanos: quem recebe o resultado (as rotas de configuração) nunca tem a chave em mãos.
 */
export function providerAvailability(
  keys: Readonly<Partial<Record<SettingsProvider, string | undefined>>>,
): ProviderAvailability {
  const available = (provider: SettingsProvider): boolean => {
    const key = keys[provider];
    return IMPLEMENTED.has(provider) && key !== undefined && key !== '';
  };
  return {
    anthropic: available('anthropic'),
    openai: available('openai'),
    openrouter: available('openrouter'),
  };
}

/** O modelo está na lista do provedor? */
export function isCatalogModel(
  provider: SettingsProvider,
  model: string,
  catalog: ModelCatalog = MODEL_CATALOG,
): boolean {
  return catalog[provider].includes(model);
}

/** Por que uma escolha de provedor e modelo não vale; `null` quando vale. */
export type ChoiceRefusal = 'provider_unavailable' | 'model_not_in_catalog';

/**
 * Confere uma escolha de provedor e modelo, para salvar (routes/settings.ts) e para testar
 * (routes/test-call.ts): o provedor tem de estar disponível e o modelo, no catálogo dele. A
 * disponibilidade vem primeiro: o provedor sem chave responde "indisponível" com qualquer modelo.
 */
export function refuseChoice(
  availability: ProviderAvailability,
  provider: SettingsProvider,
  model: string,
  catalog: ModelCatalog = MODEL_CATALOG,
): ChoiceRefusal | null {
  if (!availability[provider]) return 'provider_unavailable';
  if (!isCatalogModel(provider, model, catalog)) return 'model_not_in_catalog';
  return null;
}

/**
 * Os provedores na ordem do contrato, cada um com a disponibilidade e os modelos; o preço é lido
 * da tabela de preços na hora, para haver uma fonte só.
 */
export function providerStatuses(
  availability: ProviderAvailability,
  table: PricingTable = PRICING,
  catalog: ModelCatalog = MODEL_CATALOG,
): ProviderStatus[] {
  return SETTINGS_PROVIDERS.map((id) => ({
    id,
    available: availability[id],
    models: catalog[id].map((model) => {
      const price = table[model];
      return {
        id: model,
        price:
          price === undefined
            ? null
            : { inputUsdPerMillion: price.input, outputUsdPerMillion: price.output },
      };
    }),
  }));
}

export type ImageModelCatalog = Readonly<Record<ImageSettingsProvider, readonly string[]>>;

/**
 * Os modelos de imagem que a configuração pode escolher, por provedor, no formato do IMAGE_MODEL
 * (`<provedor>:<modelo>`). Lista fechada, como a de texto, e à parte do IMAGE_PRICE_USD: modelo
 * sem preço cadastrado sai com `price` nulo.
 */
export const IMAGE_MODEL_CATALOG = {
  // ADR 0042 da raiz: o mesmo modelo do Google e uma alternativa barata.
  openrouter: [
    'openrouter:google/gemini-nano-banana-2.1',
    'openrouter:black-forest-labs/flux-3-1-image',
  ],
  // ADR 0037 da raiz.
  google: ['google:gemini-nano-banana-2.1'],
} as const satisfies ImageModelCatalog;

export type ImageProviderAvailability = Readonly<Record<ImageSettingsProvider, boolean>>;

/**
 * Disponibilidade de cada provedor de imagem, calculada no boot a partir das chaves do ambiente:
 * a do OpenRouter é a OPENROUTER_API_KEY dos textos, e a do Google, a IMAGE_API_KEY. Devolve só
 * booleanos, como a de texto.
 */
export function imageProviderAvailability(
  keys: Readonly<Partial<Record<ImageSettingsProvider, string | undefined>>>,
): ImageProviderAvailability {
  const available = (provider: ImageSettingsProvider): boolean => {
    const key = keys[provider];
    return key !== undefined && key !== '';
  };
  return { openrouter: available('openrouter'), google: available('google') };
}

/**
 * Confere uma escolha de imagem, para salvar (routes/settings.ts): o provedor tem de ter chave e
 * o modelo, estar na lista dele. A disponibilidade vem primeiro, como na de texto.
 */
export function refuseImageChoice(
  availability: ImageProviderAvailability,
  provider: ImageSettingsProvider,
  model: string,
  catalog: ImageModelCatalog = IMAGE_MODEL_CATALOG,
): ChoiceRefusal | null {
  if (!availability[provider]) return 'provider_unavailable';
  if (!catalog[provider].includes(model)) return 'model_not_in_catalog';
  return null;
}

/**
 * Os provedores de imagem na ordem do contrato, cada um com a disponibilidade e os modelos; o
 * preço por imagem é lido da tabela na hora, para haver uma fonte só.
 */
export function imageProviderStatuses(
  availability: ImageProviderAvailability,
  table: ImagePricingTable = IMAGE_PRICE_USD,
  catalog: ImageModelCatalog = IMAGE_MODEL_CATALOG,
): ImageProviderStatus[] {
  return IMAGE_SETTINGS_PROVIDERS.map((id) => ({
    id,
    available: availability[id],
    models: catalog[id].map((model) => {
      const price = table[model];
      return { id: model, price: price === undefined ? null : { usdPerImage: price } };
    }),
  }));
}
