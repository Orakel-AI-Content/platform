import {
  EXAMPLE_RECIPE_ID,
  ExampleRecipeOutputSchema,
  REFERENCE_TEST_RECIPE_ID,
  ReferenceTestRecipeOutputSchema,
  SITE_PROFILE_RECIPE_ID,
  SiteProfileRecipeOutputSchema,
} from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { exampleRecipe } from './example.ts';
import { referenceTestRecipe } from './reference-test.ts';
import { RECIPES, getRecipe } from './registry.ts';
import { siteProfileRecipe } from './site-profile.ts';

describe('receita de exemplo', () => {
  it('declara id, versão, seções exigidas e o schema de saída do contrato', () => {
    expect(exampleRecipe.id).toBe(EXAMPLE_RECIPE_ID);
    expect(Number.isInteger(exampleRecipe.version) && exampleRecipe.version > 0).toBe(true);
    expect(exampleRecipe.requiredSections.length).toBeGreaterThan(0);
    expect(exampleRecipe.outputSchema).toBe(ExampleRecipeOutputSchema);
    expect(exampleRecipe.instructions.trim()).not.toBe('');
  });
});

describe('receita de teste do material de consulta', () => {
  it('declara id, versão, as seções da receita de exemplo e o schema de saída do contrato', () => {
    expect(referenceTestRecipe.id).toBe(REFERENCE_TEST_RECIPE_ID);
    expect(referenceTestRecipe.version).toBe(1);
    expect(referenceTestRecipe.requiredSections).toEqual(['theme_audience', 'editorial_style']);
    expect(referenceTestRecipe.outputSchema).toBe(ReferenceTestRecipeOutputSchema);
    expect(referenceTestRecipe.instructions).toContain('material de consulta');
  });

  it('está no registro', () => {
    expect(getRecipe(REFERENCE_TEST_RECIPE_ID)).toEqual({ ok: true, recipe: referenceTestRecipe });
  });
});

describe('receita do perfil do site', () => {
  it('declara id, versão, nenhuma seção exigida e o schema de saída do contrato', () => {
    expect(siteProfileRecipe.id).toBe(SITE_PROFILE_RECIPE_ID);
    expect(siteProfileRecipe.version).toBe(1);
    expect(siteProfileRecipe.requiredSections).toEqual([]);
    expect(siteProfileRecipe.outputSchema).toBe(SiteProfileRecipeOutputSchema);
  });

  it('diz que a ficha de fatos não é proposta e que dado de responsável, contato ou serviço não é inventado', () => {
    const { instructions } = siteProfileRecipe;
    expect(instructions).toContain('Não proponha a ficha de fatos');
    expect(instructions).toContain(
      'Não invente dado de responsável, empresa, contato (e-mail, telefone, endereço, rede social) nem serviço',
    );
  });

  it('está no registro', () => {
    expect(getRecipe(SITE_PROFILE_RECIPE_ID)).toEqual({ ok: true, recipe: siteProfileRecipe });
  });
});

describe('getRecipe', () => {
  it('devolve a receita pelo id', () => {
    expect(getRecipe(EXAMPLE_RECIPE_ID)).toEqual({ ok: true, recipe: exampleRecipe });
  });

  it('sinaliza id desconhecido sem lançar', () => {
    expect(getRecipe('nao-existe')).toEqual({ ok: false, recipeId: 'nao-existe' });
  });

  it('não tem ids repetidos', () => {
    const ids = RECIPES.map((recipe) => recipe.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
