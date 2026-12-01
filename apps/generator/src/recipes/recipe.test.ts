import { PROFILE_SECTION_IDS } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SECTION_LABELS, missingSections, type Recipe } from './recipe.ts';

const recipe: Recipe = {
  id: 'teste',
  version: 1,
  requiredSections: ['seo', 'theme_audience', 'fact_sheet'],
  outputSchema: z.object({ text: z.string() }),
  instructions: 'Escreva.',
};

describe('missingSections', () => {
  it('devolve lista vazia com todas as seções exigidas preenchidas', () => {
    expect(
      missingSections(recipe, { seo: 'palavras', theme_audience: 'tema', fact_sheet: 'fatos' }),
    ).toEqual([]);
  });

  it('devolve exatamente as seções ausentes ou vazias, na ordem da receita', () => {
    expect(
      missingSections(recipe, { theme_audience: 'tema', fact_sheet: '   ', monetization: 'x' }),
    ).toEqual(['seo', 'fact_sheet']);
  });

  it('ignora seções que a receita não exige', () => {
    expect(missingSections({ ...recipe, requiredSections: [] }, {})).toEqual([]);
  });
});

describe('SECTION_LABELS', () => {
  it('tem um rótulo para cada seção do contrato', () => {
    expect(Object.keys(SECTION_LABELS).sort()).toEqual([...PROFILE_SECTION_IDS].sort());
  });
});
