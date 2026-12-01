// Tabela de preços do motor (workspace#185, R2): versionada no código e alterada por PR, não
// pelo ambiente. Mesmo molde do `domain/generation/pricing.ts` do Backoffice, copiado porque um
// app não importa o outro.
import { DEFAULT_LLM_MODEL } from './env.ts';

/** Faixa de prompt longo: acima de `aboveInputTokens` de entrada, a chamada inteira usa estes preços. */
export type LongPromptPrice = { aboveInputTokens: number; input: number; output: number };

/** Dólares por milhão de tokens de entrada e de saída. */
export type ModelPrice = { input: number; output: number; longPrompt?: LongPromptPrice };

/** Preços por modelo, no formato do `LLM_MODEL` (`fixture` ou `anthropic:<modelo>`). */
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
