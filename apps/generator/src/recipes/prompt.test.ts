import type { Profile } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  EXTRA_INSTRUCTIONS_LABEL,
  PRECEDENCE_NOTE,
  STRUCTURAL_RULES,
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
