import type { Profile } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ADJUST_ANSWER_RULES,
  COMMENT_LABEL,
  CURRENT_OUTPUT_LABEL,
  EXTRA_INSTRUCTIONS_LABEL,
  NO_PREVIOUS_ADJUSTMENTS,
  PRECEDENCE_NOTE,
  PRESERVE_SUMMARY_NOTE,
  STRUCTURAL_RULES,
  SUMMARY_LABEL,
  buildAdjustPrompt,
  buildRecipePrompt,
} from './prompt.ts';
import { SECTION_LABELS, type Recipe } from './recipe.ts';

const recipe: Recipe = {
  id: 'teste',
  version: 2,
  requiredSections: ['theme_audience', 'fact_sheet'],
  outputSchema: z.object({ text: z.string() }),
  instructions: 'INSTRUCOES-DA-RECEITA',
};

const profile: Profile = {
  theme_audience: 'TEXTO-TEMA',
  fact_sheet: 'TEXTO-FATOS',
  seo: 'TEXTO-SEO',
  monetization: 'TEXTO-MONETIZACAO',
};

describe('buildRecipePrompt', () => {
  it('leva ao prompt só as seções que a receita exige, com rótulo', () => {
    const { prompt } = buildRecipePrompt(recipe, profile);
    expect(prompt).toContain(`## ${SECTION_LABELS.theme_audience}\nTEXTO-TEMA`);
    expect(prompt).toContain(`## ${SECTION_LABELS.fact_sheet}\nTEXTO-FATOS`);
    expect(prompt).not.toContain('TEXTO-SEO');
    expect(prompt).not.toContain('TEXTO-MONETIZACAO');
  });

  it('põe as instruções da receita e as regras estruturais no system', () => {
    const { system, prompt } = buildRecipePrompt(recipe, profile, 'EXTRA');
    expect(system).toContain('INSTRUCOES-DA-RECEITA');
    for (const rule of STRUCTURAL_RULES) expect(system).toContain(rule);
    expect(system).not.toContain('EXTRA');
    expect(prompt).not.toContain('INSTRUCOES-DA-RECEITA');
  });

  it('acrescenta a instrução extra em bloco rotulado, com a frase de precedência', () => {
    const { prompt } = buildRecipePrompt(recipe, profile, '  Tom descontraído.  ');
    expect(prompt).toContain(
      `# ${EXTRA_INSTRUCTIONS_LABEL}\n${PRECEDENCE_NOTE}\n\nTom descontraído.`,
    );
    expect(prompt.indexOf(EXTRA_INSTRUCTIONS_LABEL)).toBeGreaterThan(prompt.indexOf('TEXTO-FATOS'));
  });

  it('sem instrução extra, ou só com espaços, o bloco não aparece', () => {
    for (const extra of [undefined, '', '   ']) {
      const { system, prompt } = buildRecipePrompt(recipe, profile, extra);
      expect(prompt).not.toContain(EXTRA_INSTRUCTIONS_LABEL);
      expect(prompt).not.toContain(PRECEDENCE_NOTE);
      expect(system).not.toContain(PRECEDENCE_NOTE);
    }
  });

  it('é determinística e não altera as entradas', () => {
    const before = structuredClone(profile);
    expect(buildRecipePrompt(recipe, profile, 'x')).toEqual(
      buildRecipePrompt(recipe, profile, 'x'),
    );
    expect(profile).toEqual(before);
  });
});

describe('buildAdjustPrompt', () => {
  const inputs = {
    profile,
    extraInstructions: 'Tom descontraído.',
    currentOutput: { text: 'PROPOSTA-ATUAL' },
    comment: '  Encurte para duas frases.  ',
    summary: 'Trocado "você" por "a gente".',
  };

  it('mantém o system e o pedido da geração, com a mesma precedência', () => {
    const generate = buildRecipePrompt(recipe, profile, inputs.extraInstructions);
    const { system, prompt } = buildAdjustPrompt(recipe, inputs);
    expect(system).toBe(generate.system);
    expect(prompt.startsWith(generate.prompt)).toBe(true);
    expect(prompt).toContain(`# ${EXTRA_INSTRUCTIONS_LABEL}\n${PRECEDENCE_NOTE}`);
    expect(system).not.toContain('Encurte');
  });

  it('acrescenta a proposta atual, o resumo com a instrução de preservar e o comentário', () => {
    const { prompt } = buildAdjustPrompt(recipe, inputs);
    expect(prompt).toContain(`# ${CURRENT_OUTPUT_LABEL}\n`);
    expect(prompt).toContain('"text": "PROPOSTA-ATUAL"');
    expect(prompt).toContain(
      `# ${SUMMARY_LABEL}\n${PRESERVE_SUMMARY_NOTE}\n\nTrocado "você" por "a gente".`,
    );
    expect(prompt).toContain(`# ${COMMENT_LABEL}\nEncurte para duas frases.`);
    for (const rule of ADJUST_ANSWER_RULES) expect(prompt).toContain(rule);
    expect(prompt.indexOf(COMMENT_LABEL)).toBeGreaterThan(prompt.indexOf(SUMMARY_LABEL));
  });

  it('sem resumo anterior, diz que não houve ajuste', () => {
    const { prompt } = buildAdjustPrompt(recipe, { ...inputs, summary: '  ' });
    expect(prompt).toContain(`${PRESERVE_SUMMARY_NOTE}\n\n${NO_PREVIOUS_ADJUSTMENTS}`);
  });

  it('é determinística e não altera as entradas', () => {
    const before = structuredClone(inputs);
    expect(buildAdjustPrompt(recipe, inputs)).toEqual(buildAdjustPrompt(recipe, inputs));
    expect(inputs).toEqual(before);
  });
});
