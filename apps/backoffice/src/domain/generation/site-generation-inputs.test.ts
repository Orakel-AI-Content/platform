import {
  EXAMPLE_RECIPE_ID,
  ProduceArticleRequestSchema,
  RunRecipeRequestSchema,
} from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';

import { toGenerationInputs } from './site-generation-inputs.ts';

const profile = { theme_audience: 'Jardinagem para iniciantes.' };

describe('entradas de geração de um site', () => {
  it('leva perfil, instrução extra e origem com o id do site', () => {
    expect(toGenerationInputs('exemplo-a', profile, 'Frases curtas.')).toEqual({
      profile,
      extraInstructions: 'Frases curtas.',
      source: { siteId: 'exemplo-a' },
    });
  });

  it.each([undefined, '', '   '])('sem instrução (%j), a chave fica ausente', (text) => {
    const inputs = toGenerationInputs('exemplo-a', profile, text);
    expect('extraInstructions' in inputs).toBe(false);
    expect(JSON.parse(JSON.stringify(inputs))).toEqual({
      profile,
      source: { siteId: 'exemplo-a' },
    });
  });

  it.each(['Frases curtas.', undefined])(
    'passa pelos schemas de receita e de artigo (instrução %j)',
    (text) => {
      const inputs = toGenerationInputs('exemplo-a', profile, text);
      const recipe = RunRecipeRequestSchema.parse({
        mode: 'generate',
        recipeId: EXAMPLE_RECIPE_ID,
        ...inputs,
      });
      expect(recipe).toMatchObject(inputs);

      const { source, ...common } = inputs;
      const article = ProduceArticleRequestSchema.parse({
        siteId: source.siteId,
        pipelineId: 'example',
        brief: 'Como regar suculentas.',
        ...common,
      });
      expect(article).toMatchObject({ siteId: 'exemplo-a', ...common });
    },
  );
});
