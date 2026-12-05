import {
  BRIEF_MAX_LENGTH,
  EXISTING_TOPICS_MAX_COUNT,
  EXISTING_TOPICS_MAX_TOTAL_LENGTH,
} from '@orakel/generator-contract';

// Sugestões de pauta pela IA (workspace#169, R3): quantidades oferecidas, temas existentes
// mandados ao motor e o filtro do lote. Sem banco e sem framework: a Server Action e a tela
// importam daqui.

/** Quantidades de sugestões que a pessoa pode pedir. */
export const SUGGESTION_QUANTITIES = [5, 10, 20] as const;
export type SuggestionQuantity = (typeof SUGGESTION_QUANTITIES)[number];
export const DEFAULT_SUGGESTION_QUANTITY: SuggestionQuantity = 10;

export function isSuggestionQuantity(value: unknown): value is SuggestionQuantity {
  return (SUGGESTION_QUANTITIES as readonly unknown[]).includes(value);
}

/**
 * Chave de comparação de temas: sem espaços nas pontas, espaços internos colapsados e sem
 * diferença de maiúsculas. Dois temas com a mesma chave são o mesmo tema.
 */
export function topicKey(topic: string): string {
  return topic.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

/**
 * Temas existentes dentro dos tetos do contrato: cada um cortado em `BRIEF_MAX_LENGTH` e, se a
 * fila passar do número ou do total de caracteres, ficam os mais recentes (o fim da fila), que
 * são os mais perto do que a receita vai propor. Vazios saem.
 */
export function existingTopicsForGenerator(topics: readonly string[]): string[] {
  const kept: string[] = [];
  let total = 0;
  for (let index = topics.length - 1; index >= 0; index--) {
    const topic = (topics[index] ?? '').trim().slice(0, BRIEF_MAX_LENGTH).trim();
    if (topic === '') continue;
    if (kept.length === EXISTING_TOPICS_MAX_COUNT) break;
    if (total + topic.length > EXISTING_TOPICS_MAX_TOTAL_LENGTH) break;
    kept.push(topic);
    total += topic.length;
  }
  return kept.reverse();
}

/** Sugestões do lote cujo tema ainda não existe numa pauta do site, na ordem do motor. */
export function newSuggestions(
  suggested: readonly string[],
  existing: readonly string[],
): string[] {
  const known = new Set(existing.map(topicKey));
  return suggested.filter((topic) => !known.has(topicKey(topic)));
}
