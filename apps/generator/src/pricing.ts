// Tabela de preços do motor (workspace#185, R2): versionada no código e alterada por PR, não
// pelo ambiente. Mesmo molde do `domain/generation/pricing.ts` do Backoffice, copiado porque um
// app não importa o outro.
import { DEFAULT_LLM_MODEL } from './env.ts';

/** Faixa de prompt longo: acima de `aboveInputTokens` de entrada, a chamada inteira usa estes preços. */
export type LongPromptPrice = { aboveInputTokens: number; input: number; output: number };

/** Dólares por milhão de tokens de entrada e de saída. */
export type ModelPrice = { input: number; output: number; longPrompt?: LongPromptPrice };

/** Preços por modelo, no formato do `LLM_MODEL` (`fixture` ou `<provedor>:<modelo>`). */
export type PricingTable = Readonly<Record<string, ModelPrice>>;

export type TokenUsage = { inputTokens: number; outputTokens: number };

export const PRICING = {
  // https://platform.claude.com/docs/en/models/haiku-5-5/overview, consultado em 2026-12-01.
  [DEFAULT_LLM_MODEL]: {
    input: 0.1,
    output: 0.5,
    longPrompt: { aboveInputTokens: 100_000, input: 0.5, output: 2.5 },
  },
  // O modo simulado não chama o provedor: custa zero, que é diferente de desconhecido.
  fixture: { input: 0, output: 0 },
} as const satisfies PricingTable;

/**
 * Dólares por busca na web, por provedor (platform#1090; ADR 0035 da raiz). Só a busca é cobrada
 * à parte; a leitura de página custa os tokens do conteúdo, já na conta dos tokens.
 */
export const WEB_SEARCH_PRICE_USD = {
  // US$ 10 por 1.000 buscas; busca que falha não é cobrada.
  // https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool, consultado em
  // 2026-12-01.
  anthropic: 10 / 1000,
  fixture: 0,
} as const satisfies Readonly<Record<'anthropic' | 'fixture', number>>;

/** Dólares por imagem gerada, por modelo, no formato do IMAGE_MODEL (`fixture` ou `<provedor>:<modelo>`). */
export type ImagePricingTable = Readonly<Record<string, number>>;

/**
 * Dólares por imagem, por modelo de imagem (platform#1195). O preço de cada provedor entra com a
 * fonte e a data da consulta, como a busca acima.
 */
export const IMAGE_PRICE_USD = {
  // Google (ADR 0037 da raiz): o modelo é cobrado por token de saída, US$ 30 por milhão, e a
  // tabela do provedor publica o equivalente por imagem: US$ 0,0336 na imagem de 1K (1.120
  // tokens), que é o tamanho padrão e o único que o motor pede. Fora deste preço ficam os tokens
  // do pedido e os de raciocínio do modelo, cobrados à parte: o custo registrado é um piso.
  // https://aistudio.google.com/docs/pricing, consultado em 2026-12-05.
  'google:gemini-nano-banana-2.1': 0.0336,
  // OpenRouter (ADR 0042 da raiz): estes dois preços só valem quando a resposta não traz o
  // `usage.cost`; quando traz, a execução grava o valor informado (generate-image.ts).
  // O mesmo modelo do Google, ao mesmo preço por token de saída de imagem (US$ 30 por milhão). A
  // página não publica preço por imagem: vale o equivalente da imagem de 1K (1.120 tokens) da
  // ADR 0037, que é o tamanho padrão e o único que o motor pede. É um piso, como no Google direto.
  // https://openrouter.ai/google/gemini-nano-banana-2.1, consultado em 2026-12-08.
  'openrouter:google/gemini-nano-banana-2.1': 0.0336,
  // "A partir de US$ 0,0075 por imagem": o menor preço da página, que varia com a qualidade e o
  // tamanho. O motor não escolhe nenhum dos dois, então o valor é um piso.
  // https://openrouter.ai/black-forest-labs/flux-3-1-image, consultado em 2026-12-08.
  'openrouter:black-forest-labs/flux-3-1-image': 0.0075,
  // O modo simulado não chama o provedor: custa zero, que é diferente de desconhecido.
  fixture: 0,
} as const satisfies ImagePricingTable;

const PER_MILLION = 1_000_000;

/** Custo em dólares de uma chamada; `null` quando o modelo não está na tabela (não é erro). */
export function costUsd(
  model: string,
  usage: TokenUsage,
  table: PricingTable = PRICING,
): number | null {
  const price = table[model];
  if (price === undefined) return null;
  const tier =
    price.longPrompt !== undefined && usage.inputTokens > price.longPrompt.aboveInputTokens
      ? price.longPrompt
      : price;
  return (usage.inputTokens * tier.input + usage.outputTokens * tier.output) / PER_MILLION;
}

/**
 * Custo de uma chamada com buscas: o dos tokens mais o das buscas. Desconhecido (`null`) quando o
 * dos tokens é: uma parte só não é o custo da chamada.
 */
export function costWithSearchesUsd(
  model: string,
  usage: TokenUsage,
  searches: { provider: keyof typeof WEB_SEARCH_PRICE_USD; count: number },
  table: PricingTable = PRICING,
): number | null {
  const tokens = costUsd(model, usage, table);
  if (tokens === null) return null;
  return tokens + searches.count * WEB_SEARCH_PRICE_USD[searches.provider];
}

/**
 * Custo em dólares de uma chamada de imagem: o preço por imagem vezes as imagens devolvidas.
 * `null` quando o modelo não está na tabela: desconhecido, não zero.
 */
export function imageCostUsd(
  model: string,
  images: number,
  table: ImagePricingTable = IMAGE_PRICE_USD,
): number | null {
  const price = table[model];
  return price === undefined ? null : price * images;
}
