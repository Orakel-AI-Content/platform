import {
  BRIEF_MAX_LENGTH,
  EXISTING_TOPICS_MAX_COUNT,
  EXISTING_TOPICS_MAX_TOTAL_LENGTH,
} from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';

import {
  existingTopicsForGenerator,
  isSuggestionQuantity,
  newSuggestions,
  topicKey,
} from './suggestions.ts';

describe('sugestões de pauta', () => {
  it('oferece só 5, 10 ou 20', () => {
    expect([5, 10, 20].every(isSuggestionQuantity)).toBe(true);
    expect([0, 1, 15, 21, '10', undefined].some(isSuggestionQuantity)).toBe(false);
  });

  it('compara temas sem diferenciar maiúsculas nem espaços', () => {
    expect(topicKey('  Poda   de ROSEIRAS ')).toBe(topicKey('poda de roseiras'));
    expect(topicKey('Poda de roseiras')).not.toBe(topicKey('Poda de rosas'));
  });

  it('tira do lote o tema igual ao de uma pauta existente, mantendo a ordem', () => {
    expect(
      newSuggestions(
        ['Poda  de roseiras', 'Rega de suculentas', 'ADUBAÇÃO de orquídeas', 'Mudas'],
        ['poda de roseiras', ' Adubação de orquídeas '],
      ),
    ).toEqual(['Rega de suculentas', 'Mudas']);
  });

  it('manda todos os temas existentes quando cabem nos tetos do contrato', () => {
    expect(existingTopicsForGenerator(['A', ' B ', '', 'C'])).toEqual(['A', 'B', 'C']);
  });

  it('acima dos tetos, fica com os mais recentes, sem passar de nenhum', () => {
    const many = Array.from(
      { length: EXISTING_TOPICS_MAX_COUNT + 5 },
      (_, i) => `Tema ${String(i)}`,
    );
    const byCount = existingTopicsForGenerator(many);
    expect(byCount).toHaveLength(EXISTING_TOPICS_MAX_COUNT);
    expect(byCount.at(-1)).toBe(many.at(-1));

    const long = Array.from(
      { length: 40 },
      (_, i) => `${String(i)} ${'x'.repeat(BRIEF_MAX_LENGTH)}`,
    );
    const byLength = existingTopicsForGenerator(long);
    expect(byLength.every((topic) => topic.length <= BRIEF_MAX_LENGTH)).toBe(true);
    expect(byLength.reduce((sum, topic) => sum + topic.length, 0)).toBeLessThanOrEqual(
      EXISTING_TOPICS_MAX_TOTAL_LENGTH,
    );
    expect(byLength.at(-1)?.startsWith('39 ')).toBe(true);
  });
});
