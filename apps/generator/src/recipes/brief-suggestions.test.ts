import {
  BRIEF_SUGGESTIONS_RECIPE_ID,
  BriefSuggestionsRecipeOutputSchema,
} from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { briefSuggestionsRecipe } from './brief-suggestions.ts';
import { EXISTING_TOPICS_LABEL, PUBLISHED_TITLES_LABEL, REQUEST_LABEL } from './prompt.ts';
import { getRecipe } from './registry.ts';

describe('receita de sugestões de pauta', () => {
  const { batch } = briefSuggestionsRecipe;

  it('declara id, versão, as seções exigidas, o schema do contrato, os títulos e o lote', () => {
    expect(briefSuggestionsRecipe.id).toBe(BRIEF_SUGGESTIONS_RECIPE_ID);
    expect(briefSuggestionsRecipe.version).toBe(1);
    expect(briefSuggestionsRecipe.requiredSections).toEqual(['theme_audience', 'seo']);
    expect(briefSuggestionsRecipe.outputSchema).toBe(BriefSuggestionsRecipeOutputSchema);
    expect(briefSuggestionsRecipe.readsPublishedTitles).toBe(true);
    expect(batch).toBeDefined();
  });

  it('manda não repetir os publicados nem as pautas e seguir a orientação', () => {
    const { instructions } = briefSuggestionsRecipe;
    expect(instructions).toContain(
      `Não repita nem reformule assunto de artigo em "${PUBLISHED_TITLES_LABEL}"`,
    );
    expect(instructions).toContain(`nem de pauta em "${EXISTING_TOPICS_LABEL}"`);
    expect(instructions).toContain(`Quando houver "${REQUEST_LABEL}"`);
  });

  it('conta os temas e corta o excesso, mantendo a ordem', () => {
    const output = { topics: ['A', 'B', 'C'] };
    expect(batch?.count(output)).toBe(3);
    expect(batch?.take(output, 2)).toEqual({ topics: ['A', 'B'] });
    expect(batch?.take(output, 5)).toEqual(output);
    expect(output).toEqual({ topics: ['A', 'B', 'C'] });
  });

  it('está no registro', () => {
    expect(getRecipe(BRIEF_SUGGESTIONS_RECIPE_ID)).toEqual({
      ok: true,
      recipe: briefSuggestionsRecipe,
    });
  });
});
