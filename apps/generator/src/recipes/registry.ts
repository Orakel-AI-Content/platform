// Registro das receitas por id. Receita nova: crie o módulo ao lado e acrescente-o a RECIPES.
// Id desconhecido volta como resultado, não como exceção: a rota o traduz em erro do contrato.
import { articleAssessRecipe } from './article-assess.ts';
import { articleCorrectRecipe } from './article-correct.ts';
import { articleImagePlanRecipe } from './article-image-plan.ts';
import { articleResearchRecipe } from './article-research.ts';
import { articleSeoRecipe } from './article-seo.ts';
import { articleWriteRecipe } from './article-write.ts';
import { briefSuggestionsRecipe } from './brief-suggestions.ts';
import { exampleRecipe } from './example.ts';
import type { Recipe } from './recipe.ts';
import { referenceTestRecipe } from './reference-test.ts';
import { siteProfileRecipe } from './site-profile.ts';

export const RECIPES: readonly Recipe[] = [
  exampleRecipe,
  referenceTestRecipe,
  siteProfileRecipe,
  briefSuggestionsRecipe,
  articleResearchRecipe,
  articleWriteRecipe,
  articleSeoRecipe,
  articleImagePlanRecipe,
  articleCorrectRecipe,
  articleAssessRecipe,
];

const byId = new Map<string, Recipe>(RECIPES.map((recipe) => [recipe.id, recipe]));

export type GetRecipeResult = { ok: true; recipe: Recipe } | { ok: false; recipeId: string };

export function getRecipe(recipeId: string): GetRecipeResult {
  const recipe = byId.get(recipeId);
  return recipe === undefined ? { ok: false, recipeId } : { ok: true, recipe };
}
