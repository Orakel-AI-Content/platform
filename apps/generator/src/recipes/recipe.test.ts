import { PROFILE_SECTION_IDS, SUMMARY_MAX_LENGTH } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  SECTION_LABELS,
  adjustOutputSchema,
  batchOutputSchema,
  missingSections,
  outputName,
  publishedTitles,
  type Recipe,
} from './recipe.ts';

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

describe('adjustOutputSchema', () => {
  const schema = adjustOutputSchema(recipe);

  it('aceita a proposta no formato da receita com o resumo', () => {
    expect(schema.safeParse({ output: { text: 'novo' }, summary: 'Encurtado.' }).success).toBe(
      true,
    );
  });

  it.each([
    ['proposta fora do formato da receita', { output: { titulo: 'x' }, summary: 'ok' }],
    ['sem resumo', { output: { text: 'novo' } }],
    ['resumo vazio', { output: { text: 'novo' }, summary: '   ' }],
    [
      'resumo acima do teto do contrato',
      { output: { text: 'novo' }, summary: 'a'.repeat(SUMMARY_MAX_LENGTH + 1) },
    ],
  ])('recusa %s', (_, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });

  it('aceita o resumo exatamente no teto do contrato', () => {
    const summary = 'a'.repeat(SUMMARY_MAX_LENGTH);
    expect(schema.safeParse({ output: { text: 'novo' }, summary }).success).toBe(true);
  });
});

describe('outputName', () => {
  it('usa o id da receita na geração e um nome próprio no ajuste', () => {
    expect(outputName('teste', 'generate')).toBe('teste');
    expect(outputName('teste', 'adjust')).toBe('teste_adjust');
    expect(outputName('teste', 'adjust')).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('publishedTitles', () => {
  it('devolve só os títulos dos artigos, na ordem do snapshot, sem as páginas', () => {
    expect(
      publishedTitles({
        contents: [
          { kind: 'article', title: 'Tofu crocante em 15 minutos' },
          { kind: 'page', title: 'Sobre nós' },
          { kind: 'article', title: 'Marmita vegana da semana' },
        ],
      }),
    ).toEqual(['Tofu crocante em 15 minutos', 'Marmita vegana da semana']);
  });

  it('site sem artigos publicados: lista vazia', () => {
    expect(publishedTitles({ contents: [{ kind: 'page', title: 'Contato' }] })).toEqual([]);
  });
});

describe('batchOutputSchema', () => {
  const schema = z.object({ items: z.array(z.string()) });
  const plain: Recipe<{ items: string[] }> = {
    id: 'lista',
    version: 1,
    requiredSections: [],
    outputSchema: schema,
    instructions: 'x',
  };
  const batched: Recipe<{ items: string[] }> = {
    ...plain,
    batch: {
      count: (output) => output.items.length,
      take: (output, quantity) => ({ items: output.items.slice(0, quantity) }),
    },
  };

  it('receita sem lote, ou pedido sem quantidade, usa o schema da receita', () => {
    expect(batchOutputSchema(plain, 3)).toBe(schema);
    expect(batchOutputSchema(batched, undefined)).toBe(schema);
  });

  it('na receita de lote, exige ao menos a quantidade e aceita o excesso', () => {
    const result = batchOutputSchema(batched, 2);
    expect(result.safeParse({ items: ['a'] }).success).toBe(false);
    expect(result.safeParse({ items: ['a', 'b'] }).success).toBe(true);
    expect(result.safeParse({ items: ['a', 'b', 'c'] }).success).toBe(true);
  });
});
