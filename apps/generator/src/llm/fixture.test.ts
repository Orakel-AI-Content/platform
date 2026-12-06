import {
  IMAGE_PLAN_RECIPE_ID,
  type ImagePlanRecipeOutput,
  SEO_RECIPE_ID,
} from '@orakel/generator-contract';
import { generateText, Output } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { imagePlanSchema } from '../recipes/article-image-plan.ts';
import { articleSeoSchema } from '../recipes/article-seo.ts';
import { adjustOutputSchema, outputName } from '../recipes/recipe.ts';
import { RECIPES } from '../recipes/registry.ts';
import {
  FIXTURE_ADJUST_SUMMARY,
  FIXTURE_RECIPE_OUTPUTS,
  FIXTURE_USAGE,
  fixtureModel,
  fixtureText,
} from './fixture.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fixtureModel', () => {
  it('responde texto e uso fixos sem nenhuma chamada de rede', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
    vi.stubGlobal('fetch', fetchSpy);

    const result = await generateText({ model: fixtureModel(), prompt: 'diga oi' });

    expect(result.text).toBe(fixtureText('diga oi'));
    expect(result.usage.inputTokens).toBe(FIXTURE_USAGE.inputTokens);
    expect(result.usage.outputTokens).toBe(FIXTURE_USAGE.outputTokens);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('fixtureModel com a receita de SEO estreitada aos ids do site', () => {
  it.each([
    ['com tags', [12, 30], [8, 5], { categoryIds: [12], tagIds: [8] }],
    ['sem tags', [3], [], { categoryIds: [3], tagIds: [] }],
  ])('%s, escolhe o primeiro id de cada lista, válido pelo schema', async (_, cats, tags, ids) => {
    const schema = articleSeoSchema(cats as [number, ...number[]], tags);
    const result = await generateText({
      model: fixtureModel(),
      prompt: 'qualquer pedido',
      output: Output.object({ schema, name: SEO_RECIPE_ID }),
    });

    expect(result.output).toEqual({ ...(FIXTURE_RECIPE_OUTPUTS[SEO_RECIPE_ID] as object), ...ids });
    expect(schema.safeParse(result.output).success).toBe(true);
  });
});

describe('fixtureModel com o plano de imagens estreitado ao máximo do corpo', () => {
  const fixed = FIXTURE_RECIPE_OUTPUTS[IMAGE_PLAN_RECIPE_ID] as ImagePlanRecipeOutput;

  it.each([
    ['máximo 2', 2, fixed.bodyImages],
    ['máximo 0', 0, []],
  ])(
    '%s, devolve a capa e as imagens do corpo que cabem, válida pelo schema',
    async (_, max, body) => {
      const schema = imagePlanSchema(max);
      const result = await generateText({
        model: fixtureModel(),
        prompt: 'qualquer pedido',
        output: Output.object({ schema, name: IMAGE_PLAN_RECIPE_ID }),
      });

      expect(result.output).toEqual({ cover: fixed.cover, bodyImages: body });
      expect(schema.safeParse(result.output).success).toBe(true);
    },
  );
});

describe('fixtureModel com saída de receita', () => {
  it.each(RECIPES.map((recipe) => [recipe.id, recipe] as const))(
    'devolve a saída fixa da receita %s, válida pelo schema dela',
    async (id, recipe) => {
      const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
      vi.stubGlobal('fetch', fetchSpy);

      const call = () =>
        generateText({
          model: fixtureModel(),
          prompt: 'qualquer pedido',
          output: Output.object({ schema: recipe.outputSchema, name: id }),
        });
      const first = await call();
      const second = await call();

      expect(first.output).toEqual(FIXTURE_RECIPE_OUTPUTS[id]);
      expect(second.output).toEqual(first.output);
      expect(recipe.outputSchema.safeParse(first.output).success).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it.each(RECIPES.map((recipe) => [recipe.id, recipe] as const))(
    'no ajuste da receita %s, devolve a saída fixa com o resumo fixo, válida pelo schema do ajuste',
    async (id, recipe) => {
      const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
      vi.stubGlobal('fetch', fetchSpy);
      const schema = adjustOutputSchema(recipe);

      const call = () =>
        generateText({
          model: fixtureModel(),
          prompt: 'qualquer pedido',
          output: Output.object({ schema, name: outputName(id, 'adjust') }),
        });
      const first = await call();
      const second = await call();

      expect(first.output).toEqual({
        output: FIXTURE_RECIPE_OUTPUTS[id],
        summary: FIXTURE_ADJUST_SUMMARY,
      });
      expect(second.output).toEqual(first.output);
      expect(schema.safeParse(first.output).success).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('falha alto quando a receita não tem saída fixa', async () => {
    await expect(
      generateText({
        model: fixtureModel(),
        prompt: 'qualquer pedido',
        output: Output.object({ schema: z.object({}), name: 'receita-sem-fixture' }),
      }),
    ).rejects.toThrow('receita-sem-fixture');
    await expect(
      generateText({
        model: fixtureModel(),
        prompt: 'qualquer pedido',
        output: Output.object({ schema: z.object({}), name: 'receita-sem-fixture_adjust' }),
      }),
    ).rejects.toThrow('receita-sem-fixture_adjust');
  });
});
