import { generateText, Output } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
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
