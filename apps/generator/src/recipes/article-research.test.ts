import { RESEARCH_RECIPE_ID, ResearchRecipeOutputSchema } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { articleResearchRecipe } from './article-research.ts';
import {
  REFERENCES_LABEL,
  REQUEST_LABEL,
  SOURCES_FACTS_RULE,
  buildRecipePrompt,
} from './prompt.ts';
import { getRecipe } from './registry.ts';

describe('receita de pesquisa do artigo', () => {
  it('declara id, versão, as seções exigidas, o schema do contrato, a web e os fatos das fontes', () => {
    expect(articleResearchRecipe.id).toBe(RESEARCH_RECIPE_ID);
    expect(articleResearchRecipe.version).toBe(2);
    expect(articleResearchRecipe.requiredSections).toEqual(['theme_audience', 'editorial_style']);
    expect(articleResearchRecipe.outputSchema).toBe(ResearchRecipeOutputSchema);
    expect(articleResearchRecipe.readsWeb).toBe(true);
    expect(articleResearchRecipe.factsFromSources).toBe(true);
  });

  it('manda pesquisar a pauta, seguir os anexos e ler os que são links', () => {
    const { instructions } = articleResearchRecipe;
    expect(instructions).toContain(`"${REQUEST_LABEL}"`);
    expect(instructions).toContain(`"${REFERENCES_LABEL}"`);
    expect(instructions).toContain('leia essa página');
  });

  it('pede os endereços das páginas usadas em `urls` e os proíbe em `angle` e `sections`', () => {
    const { instructions } = articleResearchRecipe;
    expect(instructions).toContain(
      'Não cite endereços nem nomes de páginas em `angle` nem em `sections`.',
    );
    expect(instructions).toContain('Em `urls`, liste os endereços das páginas que você usou');
    expect(instructions).toContain('nunca um de memória nem inventado');
  });

  it('leva ao system a regra dos fatos ampliada', () => {
    const { system } = buildRecipePrompt(articleResearchRecipe, {
      theme_audience: 'Tema',
      editorial_style: 'Estilo',
    });
    expect(system).toContain(SOURCES_FACTS_RULE);
  });

  it('está no registro', () => {
    expect(getRecipe(RESEARCH_RECIPE_ID)).toEqual({ ok: true, recipe: articleResearchRecipe });
  });
});
