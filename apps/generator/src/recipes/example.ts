// Receita de exemplo da fundação (workspace#184): um texto curto de apresentação do site, só
// para provar o caminho de ponta a ponta. As receitas reais (perfil, autor, categorias,
// políticas, SEO) entram nos Epics workspace#164 e workspace#175.
import {
  EXAMPLE_RECIPE_ID,
  ExampleRecipeOutputSchema,
  type ExampleRecipeOutput,
} from '@orakel/generator-contract';
import type { Recipe } from './recipe.ts';

export const exampleRecipe: Recipe<ExampleRecipeOutput> = {
  id: EXAMPLE_RECIPE_ID,
  version: 1,
  requiredSections: ['theme_audience', 'editorial_style'],
  outputSchema: ExampleRecipeOutputSchema,
  instructions: [
    'Escreva um parágrafo curto, de 2 a 4 frases, que apresente o site a quem chega pela primeira vez.',
    'Diga do que o site trata e para quem ele é, no estilo da linha editorial.',
    'Escreva em português do Brasil.',
  ].join('\n'),
};
