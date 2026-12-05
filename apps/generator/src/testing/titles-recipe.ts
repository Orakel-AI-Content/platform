// Receita só dos testes que declara precisar dos títulos publicados (platform#1144): nenhuma
// receita real declara ainda. Os testes a põem no registro com vi.mock e `withTitlesRecipe`.
import { z } from 'zod';
import type { Recipe } from '../recipes/recipe.ts';
import type * as Registry from '../recipes/registry.ts';

export const TITLES_RECIPE_ID = 'titulos-publicados-teste';

export const titlesRecipe: Recipe<{ text: string }> = {
  id: TITLES_RECIPE_ID,
  version: 1,
  requiredSections: ['theme_audience'],
  outputSchema: z.object({ text: z.string() }),
  instructions: 'INSTRUCOES-TITULOS',
  readsPublishedTitles: true,
};

/** O registro de verdade, com a receita de teste a mais. */
export function withTitlesRecipe(original: typeof Registry): typeof Registry {
  return {
    ...original,
    getRecipe: (recipeId) =>
      recipeId === TITLES_RECIPE_ID
        ? { ok: true, recipe: titlesRecipe }
        : original.getRecipe(recipeId),
  };
}
