import { describe, expect, it } from 'vitest';

import {
  COMMENT_MAX_LENGTH,
  CONTRACT_VERSION,
  ERROR_CODES,
  EXAMPLE_RECIPE_ID,
  ErrorResponseSchema,
  ExampleRecipeOutputSchema,
  HealthSchema,
  MissingSectionsErrorSchema,
  PROFILE_SECTION_IDS,
  ProfileSchema,
  ProfileSectionIdSchema,
  RunRecipeErrorResponseSchema,
  RunRecipeRequestSchema,
  RunRecipeResponseSchema,
  SUMMARY_MAX_LENGTH,
  TestCallRequestSchema,
  TestCallResponseSchema,
} from './index.ts';

describe('saúde', () => {
  it('aceita o motor no ar com versão e versão do contrato', () => {
    const parsed = HealthSchema.safeParse({
      status: 'ok',
      version: '2026.12.01-1',
      contractVersion: CONTRACT_VERSION,
    });
    expect(parsed.success).toBe(true);
  });

  it('recusa versão do contrato diferente ou versão vazia', () => {
    expect(HealthSchema.safeParse({ status: 'ok', version: 'x', contractVersion: 2 }).success).toBe(
      false,
    );
    expect(HealthSchema.safeParse({ status: 'ok', version: '', contractVersion: 1 }).success).toBe(
      false,
    );
  });
});

describe('pedido da chamada de teste', () => {
  it('aceita um prompt', () => {
    expect(TestCallRequestSchema.parse({ prompt: '  Diga olá.  ' })).toEqual({
      prompt: 'Diga olá.',
    });
  });

  it('recusa prompt vazio, só espaços ou longo demais', () => {
    expect(TestCallRequestSchema.safeParse({ prompt: '' }).success).toBe(false);
    expect(TestCallRequestSchema.safeParse({ prompt: '   ' }).success).toBe(false);
    expect(TestCallRequestSchema.safeParse({ prompt: 'a'.repeat(4001) }).success).toBe(false);
  });
});

describe('resposta da chamada de teste', () => {
  it('traz o texto, o modelo usado e o uso em tokens', () => {
    const parsed = TestCallResponseSchema.safeParse({
      text: 'Olá.',
      model: 'claude-haiku-5-5',
      usage: { inputTokens: 12, outputTokens: 3 },
    });
    expect(parsed.success).toBe(true);
  });

  it('recusa resposta sem modelo ou com tokens negativos', () => {
    expect(
      TestCallResponseSchema.safeParse({
        text: 'Olá.',
        usage: { inputTokens: 12, outputTokens: 3 },
      }).success,
    ).toBe(false);
    expect(
      TestCallResponseSchema.safeParse({
        text: 'Olá.',
        model: 'claude-haiku-5-5',
        usage: { inputTokens: -1, outputTokens: 3 },
      }).success,
    ).toBe(false);
  });
});

describe('erro', () => {
  it.each(ERROR_CODES)('aceita o código %s com mensagem', (code) => {
    expect(ErrorResponseSchema.safeParse({ error: { code, message: 'falhou' } }).success).toBe(
      true,
    );
  });

  it('recusa código desconhecido ou mensagem vazia', () => {
    expect(
      ErrorResponseSchema.safeParse({ error: { code: 'teapot', message: 'falhou' } }).success,
    ).toBe(false);
    expect(
      ErrorResponseSchema.safeParse({ error: { code: 'internal', message: '' } }).success,
    ).toBe(false);
  });
});

describe('seções do perfil', () => {
  it('exporta as seis seções e aceita cada id', () => {
    expect(PROFILE_SECTION_IDS).toEqual([
      'theme_audience',
      'editorial_style',
      'seo',
      'monetization',
      'visual_style',
      'fact_sheet',
    ]);
    for (const id of PROFILE_SECTION_IDS) {
      expect(ProfileSectionIdSchema.safeParse(id).success).toBe(true);
    }
  });

  it('recusa id desconhecido, sozinho ou como chave do perfil', () => {
    expect(ProfileSectionIdSchema.safeParse('tone').success).toBe(false);
    expect(ProfileSchema.safeParse({ tone: 'leve' }).success).toBe(false);
  });

  it('aceita perfil parcial ou com seção vazia: quem cobra a seção é a receita', () => {
    expect(ProfileSchema.safeParse({}).success).toBe(true);
    expect(ProfileSchema.parse({ seo: '  palavras  ', fact_sheet: '' })).toEqual({
      seo: 'palavras',
      fact_sheet: '',
    });
  });
});

const profile = { theme_audience: 'Jardinagem para iniciantes.', fact_sheet: 'Fundado em 2020.' };
const usage = { inputTokens: 120, outputTokens: 40 };

describe('pedido de executar receita', () => {
  it('aceita um pedido de geração, com ou sem instrução extra', () => {
    const base = { mode: 'generate', recipeId: EXAMPLE_RECIPE_ID, profile };
    expect(RunRecipeRequestSchema.safeParse(base).success).toBe(true);
    expect(
      RunRecipeRequestSchema.safeParse({ ...base, extraInstructions: 'Tom leve.' }).success,
    ).toBe(true);
  });

  it('aceita um pedido de ajuste com proposta atual, comentário e resumo', () => {
    const parsed = RunRecipeRequestSchema.parse({
      mode: 'adjust',
      recipeId: EXAMPLE_RECIPE_ID,
      profile,
      currentOutput: { text: 'Olá.' },
      comment: '  Mais curto.  ',
      summary: 'Pediu tom leve.',
    });
    expect(parsed).toMatchObject({ mode: 'adjust', comment: 'Mais curto.' });
  });

  it('recusa ajuste sem comentário, com comentário vazio ou longo demais', () => {
    const adjust = {
      mode: 'adjust',
      recipeId: EXAMPLE_RECIPE_ID,
      profile,
      currentOutput: { text: 'Olá.' },
      summary: '',
    };
    expect(RunRecipeRequestSchema.safeParse(adjust).success).toBe(false);
    expect(RunRecipeRequestSchema.safeParse({ ...adjust, comment: '   ' }).success).toBe(false);
    expect(
      RunRecipeRequestSchema.safeParse({ ...adjust, comment: 'a'.repeat(COMMENT_MAX_LENGTH + 1) })
        .success,
    ).toBe(false);
  });

  it('recusa ajuste com resumo acima do teto, modo desconhecido ou receita vazia', () => {
    expect(
      RunRecipeRequestSchema.safeParse({
        mode: 'adjust',
        recipeId: EXAMPLE_RECIPE_ID,
        profile,
        currentOutput: { text: 'Olá.' },
        comment: 'Mais curto.',
        summary: 'a'.repeat(SUMMARY_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      RunRecipeRequestSchema.safeParse({ mode: 'chat', recipeId: EXAMPLE_RECIPE_ID, profile })
        .success,
    ).toBe(false);
    expect(
      RunRecipeRequestSchema.safeParse({ mode: 'generate', recipeId: '', profile }).success,
    ).toBe(false);
  });
});

describe('resposta de executar receita', () => {
  const response = {
    output: { text: 'Olá.' },
    recipe: { id: EXAMPLE_RECIPE_ID, version: 1 },
    model: 'claude-haiku-5-5',
    usage,
    summary: '',
  };

  it('aceita saída, receita e versão, modelo, uso e resumo', () => {
    expect(RunRecipeResponseSchema.safeParse(response).success).toBe(true);
  });

  it.each(['output', 'recipe', 'model', 'usage', 'summary'] as const)('exige %s', (field) => {
    const incomplete: Record<string, unknown> = { ...response };
    delete incomplete[field];
    expect(RunRecipeResponseSchema.safeParse(incomplete).success).toBe(false);
  });

  it('recusa versão da receita não inteira ou resumo acima do teto', () => {
    expect(
      RunRecipeResponseSchema.safeParse({
        ...response,
        recipe: { id: EXAMPLE_RECIPE_ID, version: 0 },
      }).success,
    ).toBe(false);
    expect(
      RunRecipeResponseSchema.safeParse({
        ...response,
        summary: 'a'.repeat(SUMMARY_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });
});

describe('saída da receita de exemplo', () => {
  it('aceita um texto e recusa texto vazio', () => {
    expect(ExampleRecipeOutputSchema.safeParse({ text: 'Olá.' }).success).toBe(true);
    expect(ExampleRecipeOutputSchema.safeParse({ text: '  ' }).success).toBe(false);
  });
});

describe('erro de seção ausente', () => {
  const missing = {
    error: {
      code: 'missing_profile_sections',
      message: 'faltam seções do perfil',
      missingSections: ['seo', 'fact_sheet'],
    },
  };

  it('carrega a lista das seções que faltam', () => {
    expect(MissingSectionsErrorSchema.parse(missing).error.missingSections).toEqual([
      'seo',
      'fact_sheet',
    ]);
  });

  it('recusa lista vazia ou seção desconhecida', () => {
    for (const missingSections of [[], ['tone']]) {
      expect(
        MissingSectionsErrorSchema.safeParse({ error: { ...missing.error, missingSections } })
          .success,
      ).toBe(false);
    }
  });

  it('a falha de executar receita aceita o erro comum e o de seção ausente', () => {
    expect(
      RunRecipeErrorResponseSchema.safeParse({ error: { code: 'internal', message: 'falhou' } })
        .success,
    ).toBe(true);
    expect(RunRecipeErrorResponseSchema.parse(missing)).toEqual(missing);
    expect(
      RunRecipeErrorResponseSchema.safeParse({ error: { ...missing.error, missingSections: [] } })
        .success,
    ).toBe(false);
  });

  it('o erro comum não aceita o código de seção ausente', () => {
    expect(ErrorResponseSchema.safeParse(missing).success).toBe(false);
  });
});
