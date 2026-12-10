import { describe, expect, it } from 'vitest';

import {
  CurrentImageSettingsSchema,
  CurrentSettingsSchema,
  IMAGE_SETTINGS_PROVIDERS,
  SaveSettingsRequestSchema,
  SETTINGS_PROVIDERS,
  SettingsResponseSchema,
  ArticleAssessmentSchema,
  ASSESS_RECIPE_ID,
  ArticleCostSchema,
  ASSESSMENT_CRITERIA,
  ATTACHMENT_MAX_LENGTH,
  ATTACHMENTS_MAX_COUNT,
  BLOCK_TYPE_MAX_LENGTH,
  BLOCK_TYPES_MAX_COUNT,
  IMAGE_PLAN_ALT_MAX_LENGTH,
  IMAGE_PLAN_BODY_IMAGES_LIMIT,
  IMAGE_PLAN_PROMPT_MAX_LENGTH,
  IMAGE_PLAN_RECIPE_ID,
  ImagePlanRecipeOutputSchema,
  BRIEF_MAX_LENGTH,
  BRIEF_SUGGESTIONS_RECIPE_ID,
  RESEARCH_POINTS_MAX_COUNT,
  RESEARCH_RECIPE_ID,
  RESEARCH_SECTIONS_MAX_COUNT,
  RESEARCH_TEXT_MAX_LENGTH,
  RESEARCH_URL_MAX_LENGTH,
  RESEARCH_URLS_MAX_COUNT,
  WRITE_RECIPE_ID,
  ResearchOutlineSchema,
  ResearchRecipeOutputSchema,
  SEO_DESCRIPTION_MAX_LENGTH,
  SEO_RECIPE_ID,
  SEO_SUGGESTION_NAME_MAX_LENGTH,
  SEO_SUGGESTIONS_MAX_COUNT,
  SEO_TITLE_MAX_LENGTH,
  SeoRecipeOutputSchema,
  BriefSuggestionsRecipeOutputSchema,
  COMMENT_MAX_LENGTH,
  CORRECTION_PIPELINE_ID,
  CONTRACT_VERSION,
  ContentResearchSchema,
  ContentRunsSchema,
  ERROR_CODES,
  EXAMPLE_RECIPE_ID,
  EXTRA_INSTRUCTIONS_MAX_LENGTH,
  ErrorResponseSchema,
  ExampleRecipeOutputSchema,
  EXISTING_TOPICS_MAX_COUNT,
  EXISTING_TOPICS_MAX_TOTAL_LENGTH,
  HealthSchema,
  MissingSectionsErrorSchema,
  PRODUCTION_STATUSES,
  PRODUCTION_STOP_REASONS,
  ProduceArticleRequestSchema,
  ProduceArticleResponseSchema,
  ProductionProgressSchema,
  OPINION_POINT_KEYS,
  OPINION_VERDICTS,
  PROFILE_SECTION_IDS,
  PROFILE_SECTION_MAX_LENGTH,
  PROPOSED_PROFILE_SECTION_IDS,
  ProfileSchema,
  ProfileSectionIdSchema,
  RunRecipeErrorResponseSchema,
  REFERENCE_MAX_LENGTH,
  REFERENCES_MAX_COUNT,
  REQUEST_MAX_LENGTH,
  RunInputsSchema,
  RunRecipeRequestSchema,
  RunRecipeResponseSchema,
  RunSchema,
  SiteCostSchema,
  SiteGenerationsSchema,
  SITE_PROFILE_RECIPE_ID,
  SiteProfileRecipeOutputSchema,
  SUGGESTIONS_MAX_COUNT,
  SUMMARY_MAX_LENGTH,
  TEST_CALL_FAILURE_CODES,
  TestCallErrorResponseSchema,
  TestCallFailureSchema,
  TestCallRequestSchema,
  TestCallResponseSchema,
  REGENERATE_IMAGE_ALT_MAX_LENGTH,
  REGENERATE_IMAGE_TITLE_MAX_LENGTH,
  RegenerateImageRequestSchema,
  RegenerateImageResponseSchema,
  UPLOAD_KEY_MAX_LENGTH,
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

describe('escolha a testar na chamada de teste', () => {
  const choice = { provider: 'anthropic', model: 'anthropic:claude-haiku-5-5' };

  it('aceita o prompt com provedor e modelo', () => {
    expect(TestCallRequestSchema.parse({ prompt: 'oi', ...choice })).toEqual({
      prompt: 'oi',
      ...choice,
    });
  });

  it('recusa só o provedor, só o modelo e provedor fora da lista', () => {
    const only = (extra: object) => TestCallRequestSchema.safeParse({ prompt: 'oi', ...extra });
    expect(only({ provider: 'anthropic' }).success).toBe(false);
    expect(only({ model: choice.model }).success).toBe(false);
    expect(only({ ...choice, provider: 'fixture' }).success).toBe(false);
    expect(only({ ...choice, model: '' }).success).toBe(false);
  });
});

describe('falha da chamada de teste com escolha', () => {
  const failure = (error: object) => TestCallFailureSchema.safeParse({ error });

  it('aceita os três códigos, e o status do provedor só na recusa', () => {
    expect(failure({ code: 'provider_not_available', message: 'x' }).success).toBe(true);
    expect(failure({ code: 'provider_timeout', message: 'x' }).success).toBe(true);
    expect(failure({ code: 'provider_rejected', message: 'x', providerStatus: 401 }).success).toBe(
      true,
    );
    expect(failure({ code: 'provider_rejected', message: 'x', providerStatus: null }).success).toBe(
      true,
    );
    expect(failure({ code: 'provider_rejected', message: 'x' }).success).toBe(false);
  });

  it('não se confunde com o erro comum, que segue sem os códigos novos', () => {
    for (const code of TEST_CALL_FAILURE_CODES) {
      expect(ErrorResponseSchema.safeParse({ error: { code, message: 'x' } }).success).toBe(false);
    }
    expect(failure({ code: 'provider_unavailable', message: 'x' }).success).toBe(false);
    expect(
      TestCallErrorResponseSchema.parse({ error: { code: 'bad_request', message: 'x' } }).error
        .code,
    ).toBe('bad_request');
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

describe('material de consulta em executar receita', () => {
  const base = { mode: 'generate', recipeId: EXAMPLE_RECIPE_ID, profile };

  it('aceita o pedido sem material, e com material dentro dos tetos', () => {
    expect(RunRecipeRequestSchema.safeParse(base).success).toBe(true);
    const parsed = RunRecipeRequestSchema.parse({ ...base, references: ['  Página lida.  '] });
    expect(parsed.references).toEqual(['Página lida.']);
    const full = Array.from({ length: REFERENCES_MAX_COUNT }, () =>
      'a'.repeat(REFERENCE_MAX_LENGTH),
    );
    expect(RunRecipeRequestSchema.safeParse({ ...base, references: full }).success).toBe(true);
  });

  it('recusa material acima dos tetos ou item vazio', () => {
    const tooMany = Array.from({ length: REFERENCES_MAX_COUNT + 1 }, () => 'Página.');
    expect(RunRecipeRequestSchema.safeParse({ ...base, references: tooMany }).success).toBe(false);
    expect(
      RunRecipeRequestSchema.safeParse({
        ...base,
        references: ['a'.repeat(REFERENCE_MAX_LENGTH + 1)],
      }).success,
    ).toBe(false);
    expect(RunRecipeRequestSchema.safeParse({ ...base, references: ['   '] }).success).toBe(false);
  });

  it('as entradas da execução guardam o material, na geração e no ajuste', () => {
    expect(RunInputsSchema.parse({ ...base, references: ['Página.'] })).toMatchObject({
      references: ['Página.'],
    });
    expect(
      RunInputsSchema.parse({
        mode: 'adjust',
        profile,
        references: ['Página.'],
        currentOutput: { text: 'Olá.' },
        comment: 'Mais curto.',
        summary: '',
      }),
    ).toMatchObject({ references: ['Página.'] });
  });
});

describe('pedido livre em executar receita', () => {
  const generateInputs = { mode: 'generate', profile };
  const adjustInputs = {
    mode: 'adjust',
    profile,
    currentOutput: { text: 'Olá.' },
    comment: 'Mais curto.',
    summary: '',
  };
  const generate = { ...generateInputs, recipeId: EXAMPLE_RECIPE_ID };
  const adjust = { ...adjustInputs, recipeId: EXAMPLE_RECIPE_ID };

  it.each([
    ['geração', generate],
    ['ajuste', adjust],
  ])('aceita o pedido na %s com e sem o texto, sem espaços nas pontas', (_, base) => {
    expect(RunRecipeRequestSchema.safeParse(base).success).toBe(true);
    const parsed = RunRecipeRequestSchema.parse({ ...base, request: '  Site de jardinagem.  ' });
    expect(parsed.request).toBe('Site de jardinagem.');
    const full = { ...base, request: 'a'.repeat(REQUEST_MAX_LENGTH) };
    expect(RunRecipeRequestSchema.safeParse(full).success).toBe(true);
  });

  it.each([
    ['geração', generate],
    ['ajuste', adjust],
  ])('recusa na %s o texto acima do teto ou vazio', (_, base) => {
    const long = { ...base, request: 'a'.repeat(REQUEST_MAX_LENGTH + 1) };
    expect(RunRecipeRequestSchema.safeParse(long).success).toBe(false);
    expect(RunRecipeRequestSchema.safeParse({ ...base, request: '   ' }).success).toBe(false);
  });

  it('é aditivo: o pedido de antes segue válido e igual, na versão 1 do contrato', () => {
    expect(CONTRACT_VERSION).toBe(1);
    expect(RunRecipeRequestSchema.parse(generate)).toEqual(generate);
    expect(RunRecipeRequestSchema.parse(adjust)).toEqual(adjust);
  });

  it('as entradas da execução guardam o texto, na geração e no ajuste', () => {
    expect(RunInputsSchema.parse({ ...generateInputs, request: 'Jardinagem.' })).toMatchObject({
      request: 'Jardinagem.',
    });
    expect(RunInputsSchema.parse({ ...adjustInputs, request: 'Jardinagem.' })).toMatchObject({
      request: 'Jardinagem.',
    });
    expect(RunInputsSchema.parse(generateInputs)).not.toHaveProperty('request');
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

describe('lote de sugestões em executar receita', () => {
  const generateInputs = { mode: 'generate', profile };
  const adjustInputs = {
    mode: 'adjust',
    profile,
    currentOutput: { topics: ['Adubação de orquídeas'] },
    comment: 'Mais curto.',
    summary: '',
  };
  const generate = { ...generateInputs, recipeId: BRIEF_SUGGESTIONS_RECIPE_ID };
  const adjust = { ...adjustInputs, recipeId: BRIEF_SUGGESTIONS_RECIPE_ID };

  it.each([
    ['geração', generate],
    ['ajuste', adjust],
  ])(
    'aceita na %s a quantidade de 1 a 20 e os temas existentes, sem espaços nas pontas',
    (_, base) => {
      for (const quantity of [1, 10, SUGGESTIONS_MAX_COUNT]) {
        expect(RunRecipeRequestSchema.safeParse({ ...base, quantity }).success).toBe(true);
      }
      const parsed = RunRecipeRequestSchema.parse({
        ...base,
        existingTopics: ['  Poda de roseiras  ', 'Horta em vaso'],
      });
      expect(parsed.existingTopics).toEqual(['Poda de roseiras', 'Horta em vaso']);
      expect(RunRecipeRequestSchema.safeParse({ ...base, existingTopics: [] }).success).toBe(true);
    },
  );

  it.each([0, SUGGESTIONS_MAX_COUNT + 1, 2.5, -1, '10'])('recusa a quantidade %s', (quantity) => {
    expect(RunRecipeRequestSchema.safeParse({ ...generate, quantity }).success).toBe(false);
  });

  it('recusa tema vazio, tema acima do teto, itens demais e soma acima do teto', () => {
    const refuse = (existingTopics: unknown) =>
      expect(RunRecipeRequestSchema.safeParse({ ...generate, existingTopics }).success).toBe(false);
    refuse(['  ']);
    refuse(['a'.repeat(BRIEF_MAX_LENGTH + 1)]);
    refuse(Array.from({ length: EXISTING_TOPICS_MAX_COUNT + 1 }, () => 'a'));
    const count = Math.ceil(EXISTING_TOPICS_MAX_TOTAL_LENGTH / BRIEF_MAX_LENGTH);
    refuse(Array.from({ length: count + 1 }, () => 'a'.repeat(BRIEF_MAX_LENGTH)));
  });

  it('aceita a lista no teto de itens e no teto da soma', () => {
    const many = Array.from({ length: EXISTING_TOPICS_MAX_COUNT }, () => 'a');
    expect(RunRecipeRequestSchema.safeParse({ ...generate, existingTopics: many }).success).toBe(
      true,
    );
    const size = EXISTING_TOPICS_MAX_TOTAL_LENGTH / EXISTING_TOPICS_MAX_COUNT;
    const full = Array.from({ length: EXISTING_TOPICS_MAX_COUNT }, () => 'a'.repeat(size));
    expect(RunRecipeRequestSchema.safeParse({ ...generate, existingTopics: full }).success).toBe(
      true,
    );
  });

  it('é aditivo: pedido sem os campos segue válido e igual, na versão 1 do contrato', () => {
    expect(CONTRACT_VERSION).toBe(1);
    expect(RunRecipeRequestSchema.parse(generate)).toEqual(generate);
    expect(RunRecipeRequestSchema.parse(adjust)).toEqual(adjust);
  });

  it('as entradas da execução guardam a quantidade e os temas, na geração e no ajuste', () => {
    const fields = { quantity: 5, existingTopics: ['Poda de roseiras'] };
    expect(RunInputsSchema.parse({ ...generateInputs, ...fields })).toMatchObject(fields);
    expect(RunInputsSchema.parse({ ...adjustInputs, ...fields })).toMatchObject(fields);
    const plain = RunInputsSchema.parse(generateInputs);
    expect(plain).not.toHaveProperty('quantity');
    expect(plain).not.toHaveProperty('existingTopics');
  });
});

describe('saída da receita de sugestões de pauta', () => {
  it('tem id próprio', () => {
    expect(BRIEF_SUGGESTIONS_RECIPE_ID).not.toBe(EXAMPLE_RECIPE_ID);
    expect(BRIEF_SUGGESTIONS_RECIPE_ID).not.toBe(SITE_PROFILE_RECIPE_ID);
  });

  it('aceita de 1 a 20 temas, sem espaços nas pontas', () => {
    expect(BriefSuggestionsRecipeOutputSchema.parse({ topics: ['  Poda  '] })).toEqual({
      topics: ['Poda'],
    });
    const max = Array.from({ length: SUGGESTIONS_MAX_COUNT }, (_, i) => `Tema ${String(i)}`);
    expect(BriefSuggestionsRecipeOutputSchema.safeParse({ topics: max }).success).toBe(true);
  });

  it('recusa lista vazia, temas demais, tema vazio, tema acima do teto e saída sem a lista', () => {
    const refuse = (output: unknown) =>
      expect(BriefSuggestionsRecipeOutputSchema.safeParse(output).success).toBe(false);
    refuse({ topics: [] });
    refuse({ topics: Array.from({ length: SUGGESTIONS_MAX_COUNT + 1 }, () => 'Tema') });
    refuse({ topics: ['  '] });
    refuse({ topics: ['a'.repeat(BRIEF_MAX_LENGTH + 1)] });
    refuse({});
  });
});

describe('saída da receita de SEO do artigo', () => {
  const valid = {
    title: 'Poda de roseiras no inverno',
    description: 'Quando e como podar.',
    categoryIds: [1],
    tagIds: [],
    suggestions: [{ kind: 'tag', name: 'Roseiras' }],
  };

  it('tem id próprio', () => {
    expect(SEO_RECIPE_ID).not.toBe(WRITE_RECIPE_ID);
    expect(SEO_RECIPE_ID).not.toBe(RESEARCH_RECIPE_ID);
  });

  it('aceita título e descrição nos limites, ao menos uma categoria e sugestões à parte', () => {
    const atLimit = {
      ...valid,
      title: 'a'.repeat(SEO_TITLE_MAX_LENGTH),
      description: ` ${'a'.repeat(SEO_DESCRIPTION_MAX_LENGTH)} `,
      tagIds: [2, 3],
    };
    expect(SeoRecipeOutputSchema.parse(atLimit).description).toHaveLength(
      SEO_DESCRIPTION_MAX_LENGTH,
    );
    expect(SeoRecipeOutputSchema.safeParse(valid).success).toBe(true);
  });

  it('recusa título ou descrição acima do limite, nenhuma categoria e sugestão fora do formato', () => {
    const refuse = (output: unknown) =>
      expect(SeoRecipeOutputSchema.safeParse(output).success).toBe(false);
    refuse({ ...valid, title: 'a'.repeat(SEO_TITLE_MAX_LENGTH + 1) });
    refuse({ ...valid, description: 'a'.repeat(SEO_DESCRIPTION_MAX_LENGTH + 1) });
    refuse({ ...valid, categoryIds: [] });
    refuse({ ...valid, categoryIds: [0] });
    refuse({ ...valid, tagIds: [1.5] });
    refuse({ ...valid, suggestions: [{ kind: 'series', name: 'Série' }] });
    refuse({ ...valid, suggestions: [{ kind: 'tag', name: '  ' }] });
    refuse({
      ...valid,
      suggestions: [{ kind: 'tag', name: 'a'.repeat(SEO_SUGGESTION_NAME_MAX_LENGTH + 1) }],
    });
    refuse({
      ...valid,
      suggestions: Array.from(
        { length: SEO_SUGGESTIONS_MAX_COUNT + 1 },
        () => valid.suggestions[0],
      ),
    });
  });
});

describe('saída da receita do plano de imagens do artigo', () => {
  const image = { prompt: 'Tesoura cortando um galho.', alt: 'Corte em bisel', afterBlock: 2 };
  const valid = {
    cover: { prompt: 'Roseira podada no jardim, luz da manhã.', alt: 'Roseira recém-podada' },
    bodyImages: [image],
  };

  it('tem id próprio', () => {
    expect(IMAGE_PLAN_RECIPE_ID).not.toBe(SEO_RECIPE_ID);
    expect(IMAGE_PLAN_RECIPE_ID).not.toBe(WRITE_RECIPE_ID);
  });

  it('aceita a capa sozinha e imagens do corpo até o teto', () => {
    expect(ImagePlanRecipeOutputSchema.safeParse({ ...valid, bodyImages: [] }).success).toBe(true);
    const atLimit = {
      ...valid,
      bodyImages: Array.from({ length: IMAGE_PLAN_BODY_IMAGES_LIMIT }, (_, index) => ({
        ...image,
        afterBlock: index + 1,
      })),
    };
    expect(ImagePlanRecipeOutputSchema.safeParse(atLimit).success).toBe(true);
  });

  it('recusa capa ausente, texto alternativo vazio, posição inválida e imagens além do teto', () => {
    const refuse = (output: unknown) =>
      expect(ImagePlanRecipeOutputSchema.safeParse(output).success).toBe(false);
    refuse({ bodyImages: [] });
    refuse({ ...valid, cover: { ...valid.cover, alt: '  ' } });
    refuse({ ...valid, cover: { ...valid.cover, alt: 'a'.repeat(IMAGE_PLAN_ALT_MAX_LENGTH + 1) } });
    refuse({
      ...valid,
      cover: { ...valid.cover, prompt: 'a'.repeat(IMAGE_PLAN_PROMPT_MAX_LENGTH + 1) },
    });
    refuse({ ...valid, bodyImages: [{ ...image, alt: '' }] });
    refuse({ ...valid, bodyImages: [{ ...image, afterBlock: 0 }] });
    refuse({ ...valid, bodyImages: [{ ...image, afterBlock: 1.5 }] });
    refuse({
      ...valid,
      bodyImages: Array.from({ length: IMAGE_PLAN_BODY_IMAGES_LIMIT + 1 }, () => image),
    });
  });
});

describe('pedido e resposta de outra imagem', () => {
  const request = {
    source: { siteId: 'jardim', contentId: 7 },
    profile: { theme_audience: 'Jardinagem.', visual_style: 'Fotos claras.' },
    title: 'Como podar roseiras',
    currentAlt: 'Roseira recém-podada',
    comment: 'Mostre a tesoura em primeiro plano.',
  };

  it('aceita o pedido completo e o texto alternativo atual vazio', () => {
    expect(RegenerateImageRequestSchema.safeParse(request).success).toBe(true);
    expect(RegenerateImageRequestSchema.safeParse({ ...request, currentAlt: '' }).success).toBe(
      true,
    );
  });

  it('recusa pedido sem conteúdo, sem comentário, sem título ou acima dos tetos', () => {
    const refuse = (value: unknown) =>
      expect(RegenerateImageRequestSchema.safeParse(value).success).toBe(false);
    refuse({ ...request, source: { siteId: 'jardim' } });
    refuse({ ...request, source: undefined });
    refuse({ ...request, comment: '   ' });
    refuse({ ...request, comment: 'a'.repeat(COMMENT_MAX_LENGTH + 1) });
    refuse({ ...request, title: '' });
    refuse({ ...request, title: 'a'.repeat(REGENERATE_IMAGE_TITLE_MAX_LENGTH + 1) });
    refuse({ ...request, currentAlt: 'a'.repeat(REGENERATE_IMAGE_ALT_MAX_LENGTH + 1) });
    refuse({ ...request, currentAlt: undefined });
    refuse({ ...request, profile: undefined });
  });

  it('a resposta traz a chave do envio e o texto alternativo, os dois não vazios', () => {
    const response = { uploadKey: 'uploads/jardim/abc.png', alt: 'Tesoura cortando um galho' };
    expect(RegenerateImageResponseSchema.parse(response)).toEqual(response);
    const refuse = (value: unknown) =>
      expect(RegenerateImageResponseSchema.safeParse(value).success).toBe(false);
    refuse({ ...response, uploadKey: '' });
    refuse({ ...response, uploadKey: 'a'.repeat(UPLOAD_KEY_MAX_LENGTH + 1) });
    refuse({ ...response, alt: ' ' });
    refuse({ ...response, alt: 'a'.repeat(IMAGE_PLAN_ALT_MAX_LENGTH + 1) });
    refuse({ alt: response.alt });
  });
});

describe('saída da receita de exemplo', () => {
  it('aceita um texto e recusa texto vazio', () => {
    expect(ExampleRecipeOutputSchema.safeParse({ text: 'Olá.' }).success).toBe(true);
    expect(ExampleRecipeOutputSchema.safeParse({ text: '  ' }).success).toBe(false);
  });
});

describe('saída da receita do perfil do site', () => {
  const output = {
    theme_audience: 'Jardinagem para quem mora em apartamento.',
    editorial_style: 'Tom próximo, frases curtas.',
    seo: 'Plantas de sombra, horta em vaso.',
    monetization: 'Afiliados de vasos e substratos.',
    visual_style: 'Verde, fotos claras.',
  };

  it('tem id próprio e propõe as cinco seções do perfil, sem a ficha de fatos', () => {
    expect(SITE_PROFILE_RECIPE_ID).not.toBe(EXAMPLE_RECIPE_ID);
    expect(PROPOSED_PROFILE_SECTION_IDS).toEqual(
      PROFILE_SECTION_IDS.filter((id) => id !== 'fact_sheet'),
    );
  });

  it('aceita texto em cada seção, sem espaços nas pontas', () => {
    const parsed = SiteProfileRecipeOutputSchema.parse({ ...output, seo: '  Horta em vaso.  ' });
    expect(parsed).toEqual({ ...output, seo: 'Horta em vaso.' });
  });

  it.each(PROPOSED_PROFILE_SECTION_IDS)('exige texto não vazio em %s', (section) => {
    const missing: Record<string, string> = { ...output };
    delete missing[section];
    expect(SiteProfileRecipeOutputSchema.safeParse(missing).success).toBe(false);
    expect(SiteProfileRecipeOutputSchema.safeParse({ ...output, [section]: '  ' }).success).toBe(
      false,
    );
  });

  it('recusa a ficha de fatos, chave desconhecida e seção acima do teto', () => {
    const withFacts = { ...output, fact_sheet: 'Responsável: Ana.' };
    expect(SiteProfileRecipeOutputSchema.safeParse(withFacts).success).toBe(false);
    expect(SiteProfileRecipeOutputSchema.safeParse({ ...output, extra: 'x' }).success).toBe(false);
    const long = { ...output, seo: 'a'.repeat(PROFILE_SECTION_MAX_LENGTH + 1) };
    expect(SiteProfileRecipeOutputSchema.safeParse(long).success).toBe(false);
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

describe('origem e id da execução em executar receita', () => {
  const generate = { mode: 'generate', recipeId: EXAMPLE_RECIPE_ID, profile };
  const adjust = {
    ...generate,
    mode: 'adjust',
    currentOutput: { text: 'Olá.' },
    comment: 'Mais curto.',
    summary: '',
  };

  it.each([generate, adjust])('aceita site e conteúdo, só site ou nenhum ($mode)', (request) => {
    for (const source of [{ siteId: 'jardim', contentId: 7 }, { siteId: 'jardim' }, undefined]) {
      const parsed = RunRecipeRequestSchema.parse({ ...request, source });
      expect(parsed.source).toEqual(source);
    }
  });

  it.each([generate, adjust])('recusa conteúdo sem site ou ids inválidos ($mode)', (request) => {
    for (const source of [
      { contentId: 7 },
      { siteId: '', contentId: 7 },
      { siteId: 'jardim', contentId: 0 },
      { siteId: 'jardim', contentId: 1.5 },
    ]) {
      expect(RunRecipeRequestSchema.safeParse({ ...request, source }).success).toBe(false);
    }
  });

  it('a resposta traz o id da execução, e ainda aceita resposta sem ele', () => {
    const response = {
      output: { text: 'Olá.' },
      recipe: { id: EXAMPLE_RECIPE_ID, version: 1 },
      model: 'claude-haiku-5-5',
      usage,
      summary: '',
    };
    expect(RunRecipeResponseSchema.parse({ ...response, runId: 'run-1' }).runId).toBe('run-1');
    expect(RunRecipeResponseSchema.safeParse(response).success).toBe(true);
    expect(RunRecipeResponseSchema.safeParse({ ...response, runId: '' }).success).toBe(false);
  });
});

const run = {
  id: 'run-1',
  source: { siteId: 'jardim', contentId: 7 },
  recipe: { id: EXAMPLE_RECIPE_ID, version: 1 },
  inputs: { mode: 'generate', profile, extraInstructions: 'Tom leve.' },
  model: 'claude-haiku-5-5',
  usage,
  costUsd: 0.0003,
  durationMs: 1840,
  startedAt: '2026-12-01T12:00:00.000Z',
  outcome: { status: 'succeeded' },
};

describe('execução', () => {
  it('aceita uma execução com sucesso, com origem e custo', () => {
    expect(RunSchema.safeParse(run).success).toBe(true);
  });

  it('aceita custo nulo (desconhecido), sem origem e entradas de ajuste', () => {
    const parsed = RunSchema.parse({
      ...run,
      source: null,
      costUsd: null,
      inputs: {
        mode: 'adjust',
        profile,
        currentOutput: { text: 'Olá.' },
        comment: 'Mais curto.',
        summary: '',
      },
    });
    expect(parsed.costUsd).toBeNull();
    expect(parsed.source).toBeNull();
  });

  it.each(['recipe', 'inputs', 'model', 'usage', 'durationMs', 'outcome', 'costUsd'] as const)(
    'exige %s',
    (field) => {
      const incomplete: Record<string, unknown> = { ...run };
      delete incomplete[field];
      expect(RunSchema.safeParse(incomplete).success).toBe(false);
    },
  );

  it('a falha carrega o motivo, e o sucesso não aceita falha sem ele', () => {
    const failed = RunSchema.parse({
      ...run,
      outcome: { status: 'failed', reason: 'provider_unavailable' },
    });
    expect(failed.outcome).toEqual({ status: 'failed', reason: 'provider_unavailable' });
    expect(RunSchema.safeParse({ ...run, outcome: { status: 'failed' } }).success).toBe(false);
    expect(RunSchema.safeParse({ ...run, outcome: { status: 'failed', reason: '' } }).success).toBe(
      false,
    );
  });

  it('recusa custo negativo, duração não inteira e data fora do ISO', () => {
    expect(RunSchema.safeParse({ ...run, costUsd: -0.01 }).success).toBe(false);
    expect(RunSchema.safeParse({ ...run, durationMs: 1.5 }).success).toBe(false);
    expect(RunSchema.safeParse({ ...run, startedAt: '01/12/2026' }).success).toBe(false);
  });
});

describe('execuções de um conteúdo', () => {
  const content = {
    siteId: 'jardim',
    contentId: 7,
    runs: [run, { ...run, id: 'run-2', costUsd: null }],
    knownCostUsd: 0.0003,
    runCount: 2,
    unknownCostRunCount: 1,
  };

  it('aceita as execuções com o custo somado', () => {
    expect(ContentRunsSchema.safeParse(content).success).toBe(true);
    expect(
      ContentRunsSchema.safeParse({
        ...content,
        runs: [],
        knownCostUsd: 0,
        runCount: 0,
        unknownCostRunCount: 0,
      }).success,
    ).toBe(true);
  });

  it('recusa contagem diferente da lista ou desconhecidas acima do total', () => {
    expect(ContentRunsSchema.safeParse({ ...content, runCount: 3 }).success).toBe(false);
    expect(ContentRunsSchema.safeParse({ ...content, unknownCostRunCount: 3 }).success).toBe(false);
  });
});

describe('total de um site no período', () => {
  const total = {
    siteId: 'jardim',
    from: '2026-11-01',
    to: '2026-11-30',
    knownCostUsd: 1.25,
    runCount: 40,
    unknownCostRunCount: 3,
  };

  it('traz a soma do custo conhecido, as execuções e as de custo desconhecido', () => {
    expect(SiteCostSchema.parse(total)).toEqual(total);
  });

  it.each(['knownCostUsd', 'runCount', 'unknownCostRunCount'] as const)('exige %s', (field) => {
    const incomplete: Record<string, unknown> = { ...total };
    delete incomplete[field];
    expect(SiteCostSchema.safeParse(incomplete).success).toBe(false);
  });

  it('recusa período invertido, data fora do ISO ou desconhecidas acima do total', () => {
    expect(SiteCostSchema.safeParse({ ...total, from: '2026-12-01' }).success).toBe(false);
    expect(SiteCostSchema.safeParse({ ...total, to: '30/11/2026' }).success).toBe(false);
    expect(SiteCostSchema.safeParse({ ...total, unknownCostRunCount: 41 }).success).toBe(false);
  });
});

describe('custo de um artigo', () => {
  const production = {
    productionId: 'prod-1',
    status: 'completed',
    requestedAt: '2026-11-03T10:00:00Z',
    extraInstructions: 'Tom leve.',
    stages: [
      { stageId: 'draft', attempts: 2, knownCostUsd: 0.1, runCount: 2, unknownCostRunCount: 0 },
      { stageId: 'review', attempts: 1, knownCostUsd: 0.2, runCount: 2, unknownCostRunCount: 1 },
    ],
    knownCostUsd: 0.30000000000000004,
    runCount: 4,
    unknownCostRunCount: 1,
  };
  const article = {
    siteId: 'jardim',
    contentId: 7,
    productions: [production],
    knownCostUsd: 0.3,
    runCount: 4,
    unknownCostRunCount: 1,
  };

  it('aceita as produções com as etapas e o total somado', () => {
    expect(ArticleCostSchema.parse(article)).toEqual(article);
  });

  it('aceita a instrução extra ausente e o artigo sem produção', () => {
    const withoutInstructions: Record<string, unknown> = { ...production };
    delete withoutInstructions.extraInstructions;
    const parsed = ArticleCostSchema.parse({ ...article, productions: [withoutInstructions] });
    expect(parsed.productions[0]?.extraInstructions).toBeUndefined();
    expect(
      ArticleCostSchema.safeParse({
        ...article,
        productions: [],
        knownCostUsd: 0,
        runCount: 0,
        unknownCostRunCount: 0,
      }).success,
    ).toBe(true);
  });

  it('recusa total do artigo diferente da soma das produções', () => {
    expect(ArticleCostSchema.safeParse({ ...article, knownCostUsd: 0.31 }).success).toBe(false);
    expect(ArticleCostSchema.safeParse({ ...article, runCount: 5 }).success).toBe(false);
    expect(ArticleCostSchema.safeParse({ ...article, unknownCostRunCount: 0 }).success).toBe(false);
  });

  it('recusa total da produção diferente da soma das etapas', () => {
    const wrong = { ...production, knownCostUsd: 0.4, runCount: 4 };
    expect(
      ArticleCostSchema.safeParse({ ...article, productions: [wrong], knownCostUsd: 0.4 }).success,
    ).toBe(false);
  });

  it('recusa custo desconhecido acima do total de execuções', () => {
    const stage = {
      stageId: 'draft',
      attempts: 1,
      knownCostUsd: 0,
      runCount: 1,
      unknownCostRunCount: 2,
    };
    const totals = { knownCostUsd: 0, runCount: 1, unknownCostRunCount: 2 };
    expect(
      ArticleCostSchema.safeParse({
        ...article,
        productions: [{ ...production, stages: [stage], ...totals }],
        ...totals,
      }).success,
    ).toBe(false);
  });

  it('recusa estado fora dos da produção', () => {
    expect(
      ArticleCostSchema.safeParse({ ...article, productions: [{ ...production, status: 'done' }] })
        .success,
    ).toBe(false);
  });
});

describe('gerações de um site no período', () => {
  const productionLine = {
    kind: 'article_production',
    status: 'completed',
    productionId: 'prod-1',
    pipelineId: 'example',
    contentId: 7,
    startedAt: '2026-11-03T10:00:00Z',
    knownCostUsd: 0.3,
    runCount: 4,
    unknownCostRunCount: 1,
  };
  const stoppedLine = {
    ...productionLine,
    status: 'stopped',
    productionId: 'prod-2',
    contentId: null,
    stopReason: 'cost_ceiling',
    knownCostUsd: 0.5,
    runCount: 3,
    unknownCostRunCount: 0,
  };
  const recipeLine = {
    kind: 'recipe_run',
    runId: 'run-9',
    recipe: { id: 'site-profile', version: 1 },
    outcome: { status: 'succeeded' },
    costUsd: 0.02,
    startedAt: '2026-11-05T12:00:00Z',
  };
  const unknownRecipeLine = {
    ...recipeLine,
    runId: 'run-10',
    outcome: { status: 'failed', reason: 'tempo esgotado' },
    costUsd: null,
  };
  const generations = {
    siteId: 'jardim',
    from: '2026-11-01',
    to: '2026-11-30',
    generations: [productionLine, stoppedLine, recipeLine, unknownRecipeLine],
    groups: [
      {
        group: { kind: 'article_production' },
        knownCostUsd: 0.8,
        runCount: 7,
        unknownCostRunCount: 1,
      },
      {
        group: { kind: 'recipe', recipeId: 'site-profile' },
        knownCostUsd: 0.02,
        runCount: 2,
        unknownCostRunCount: 1,
      },
    ],
    knownCostUsd: 0.82,
    runCount: 9,
    unknownCostRunCount: 2,
  };

  it('aceita as linhas, os totais por grupo e o total do período', () => {
    expect(SiteGenerationsSchema.parse(generations)).toEqual(generations);
  });

  it('aceita o período sem gerações', () => {
    expect(
      SiteGenerationsSchema.safeParse({
        ...generations,
        generations: [],
        groups: [],
        knownCostUsd: 0,
        runCount: 0,
        unknownCostRunCount: 0,
      }).success,
    ).toBe(true);
  });

  it('recusa total do período diferente da soma das linhas', () => {
    expect(SiteGenerationsSchema.safeParse({ ...generations, knownCostUsd: 0.9 }).success).toBe(
      false,
    );
    expect(SiteGenerationsSchema.safeParse({ ...generations, runCount: 8 }).success).toBe(false);
    expect(
      SiteGenerationsSchema.safeParse({ ...generations, unknownCostRunCount: 1 }).success,
    ).toBe(false);
  });

  it('recusa total por grupo diferente das linhas, grupo faltando ou repetido', () => {
    const [articleGroup, recipeGroup] = generations.groups;
    const wrongGroup = { ...recipeGroup, knownCostUsd: 0.03 };
    expect(
      SiteGenerationsSchema.safeParse({ ...generations, groups: [articleGroup, wrongGroup] })
        .success,
    ).toBe(false);
    expect(
      SiteGenerationsSchema.safeParse({ ...generations, groups: [articleGroup] }).success,
    ).toBe(false);
    expect(
      SiteGenerationsSchema.safeParse({
        ...generations,
        groups: [articleGroup, recipeGroup, articleGroup],
      }).success,
    ).toBe(false);
  });

  it('recusa custo desconhecido acima do total de execuções', () => {
    const line = { ...productionLine, runCount: 1, unknownCostRunCount: 2, knownCostUsd: 0 };
    const totals = { knownCostUsd: 0, runCount: 1, unknownCostRunCount: 2 };
    expect(
      SiteGenerationsSchema.safeParse({
        ...generations,
        generations: [line],
        groups: [{ group: { kind: 'article_production' }, ...totals }],
        ...totals,
      }).success,
    ).toBe(false);
  });

  it('exige o motivo na produção parada e aceita o conteúdo nulo', () => {
    const withoutReason: Record<string, unknown> = { ...stoppedLine };
    delete withoutReason.stopReason;
    const lines = [productionLine, withoutReason, recipeLine, unknownRecipeLine];
    expect(SiteGenerationsSchema.safeParse({ ...generations, generations: lines }).success).toBe(
      false,
    );
    const parsed = SiteGenerationsSchema.parse(generations);
    expect(parsed.generations[1]).toMatchObject({ contentId: null, stopReason: 'cost_ceiling' });
  });

  it.each(['recipe', 'runId'] as const)('exige %s na geração assistida', (field) => {
    const line: Record<string, unknown> = { ...recipeLine };
    delete line[field];
    const lines = [productionLine, stoppedLine, line, unknownRecipeLine];
    expect(SiteGenerationsSchema.safeParse({ ...generations, generations: lines }).success).toBe(
      false,
    );
  });

  it('exige a versão da receita na geração assistida', () => {
    const line = { ...recipeLine, recipe: { id: 'site-profile' } };
    const lines = [productionLine, stoppedLine, line, unknownRecipeLine];
    expect(SiteGenerationsSchema.safeParse({ ...generations, generations: lines }).success).toBe(
      false,
    );
  });

  it('recusa período invertido', () => {
    expect(SiteGenerationsSchema.safeParse({ ...generations, from: '2026-12-01' }).success).toBe(
      false,
    );
  });
});

describe('pedido de produzir artigo', () => {
  const request = {
    siteId: 'jardim',
    pipelineId: 'example',
    brief: '  Como podar roseiras no inverno.  ',
    attachments: ['Ficha da roseira.'],
    profile,
    extraInstructions: 'Tom leve.',
  };

  it('aceita o pedido completo e tira os espaços da pauta', () => {
    const parsed = ProduceArticleRequestSchema.parse(request);
    expect(parsed.brief).toBe('Como podar roseiras no inverno.');
    expect(parsed.attachments).toEqual(['Ficha da roseira.']);
  });

  it('aceita pedido sem anexos e sem instruções extras', () => {
    const minimal: Record<string, unknown> = { ...request };
    delete minimal.attachments;
    delete minimal.extraInstructions;
    expect(ProduceArticleRequestSchema.safeParse(minimal).success).toBe(true);
  });

  it.each(['siteId', 'pipelineId', 'brief', 'profile'] as const)('exige %s', (field) => {
    const incomplete: Record<string, unknown> = { ...request };
    delete incomplete[field];
    expect(ProduceArticleRequestSchema.safeParse(incomplete).success).toBe(false);
  });

  it('recusa pipeline ou site vazio, pauta vazia ou acima do teto', () => {
    for (const change of [
      { pipelineId: '' },
      { siteId: '' },
      { brief: '   ' },
      { brief: 'a'.repeat(BRIEF_MAX_LENGTH + 1) },
    ]) {
      expect(ProduceArticleRequestSchema.safeParse({ ...request, ...change }).success).toBe(false);
    }
  });

  it('recusa anexo vazio, acima do teto ou anexos demais', () => {
    for (const attachments of [
      [''],
      ['a'.repeat(ATTACHMENT_MAX_LENGTH + 1)],
      Array.from({ length: ATTACHMENTS_MAX_COUNT + 1 }, () => 'anexo'),
    ]) {
      expect(ProduceArticleRequestSchema.safeParse({ ...request, attachments }).success).toBe(
        false,
      );
    }
  });

  it('aceita o autor do artigo como inteiro positivo, e o pedido sem ele', () => {
    expect(ProduceArticleRequestSchema.parse({ ...request, authorId: 7 }).authorId).toBe(7);
    expect(ProduceArticleRequestSchema.parse(request).authorId).toBeUndefined();
  });

  it('aceita os tipos de bloco do site, e o pedido sem eles', () => {
    const blockTypes = ['paragraph', 'heading'];
    expect(ProduceArticleRequestSchema.parse({ ...request, blockTypes }).blockTypes).toEqual(
      blockTypes,
    );
    expect(ProduceArticleRequestSchema.parse(request).blockTypes).toBeUndefined();
  });

  it.each([
    [[]],
    [['']],
    [['  ']],
    [['a'.repeat(BLOCK_TYPE_MAX_LENGTH + 1)]],
    [Array.from({ length: BLOCK_TYPES_MAX_COUNT + 1 }, (_, i) => `bloco-${i}`)],
  ])('recusa a lista de tipos de bloco %#', (blockTypes) => {
    expect(ProduceArticleRequestSchema.safeParse({ ...request, blockTypes }).success).toBe(false);
  });

  it.each([0, -1, 1.5, '1', null])('recusa o autor %j', (authorId) => {
    expect(ProduceArticleRequestSchema.safeParse({ ...request, authorId }).success).toBe(false);
  });

  it('reusa o perfil e os tetos existentes: seção desconhecida e instruções longas são recusadas', () => {
    expect(
      ProduceArticleRequestSchema.safeParse({ ...request, profile: { pricing: 'Grátis.' } })
        .success,
    ).toBe(false);
    expect(
      ProduceArticleRequestSchema.safeParse({
        ...request,
        extraInstructions: 'a'.repeat(EXTRA_INSTRUCTIONS_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });
});

describe('pedido de produzir artigo com os dados da correção', () => {
  const correction = {
    contentId: 12,
    baseVersion: 3,
    comment: '  Troque o exemplo do segundo parágrafo.  ',
    version: {
      kind: 'article',
      slug: 'poda',
      title: 'Poda de roseiras',
      blocks: [
        { n: 1, type: 'text', content: [] },
        { n: 2, type: 'image', mediaId: 5, alt: 'Roseira' },
      ],
    },
  };
  const request = {
    siteId: 'jardim',
    pipelineId: CORRECTION_PIPELINE_ID,
    brief: 'Poda de roseiras',
    profile,
    correction,
  };

  it('aceita a correção, tira os espaços do comentário e guarda a versão como veio', () => {
    const parsed = ProduceArticleRequestSchema.parse(request);
    expect(parsed.correction?.comment).toBe('Troque o exemplo do segundo parágrafo.');
    expect(parsed.correction?.version).toEqual(correction.version);
  });

  it('recusa o pipeline de correção sem os dados da correção', () => {
    const incomplete: Record<string, unknown> = { ...request };
    delete incomplete.correction;
    const parsed = ProduceArticleRequestSchema.safeParse(incomplete);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['correction']);
  });

  it('o pedido dos outros pipelines continua válido sem os dados da correção', () => {
    const article: Record<string, unknown> = { ...request, pipelineId: 'article' };
    delete article.correction;
    expect(ProduceArticleRequestSchema.safeParse(article).success).toBe(true);
  });

  it.each([
    { contentId: 0 },
    { baseVersion: 1.5 },
    { comment: '   ' },
    { comment: 'a'.repeat(COMMENT_MAX_LENGTH + 1) },
    { version: { title: 'Sem blocos', blocks: [] } },
    { version: { blocks: [{ type: 'text' }] } },
    { version: { blocks: [{ n: 1, type: '' }] } },
  ])('recusa a correção %j', (change) => {
    expect(
      ProduceArticleRequestSchema.safeParse({
        ...request,
        correction: { ...correction, ...change },
      }).success,
    ).toBe(false);
  });

  it('a correção é aditiva: o contrato segue na versão 1', () => {
    expect(CONTRACT_VERSION).toBe(1);
  });
});

describe('resposta de produzir artigo', () => {
  it('traz o id opaco da produção', () => {
    expect(ProduceArticleResponseSchema.parse({ productionId: 'prod-1' })).toEqual({
      productionId: 'prod-1',
    });
    expect(ProduceArticleResponseSchema.safeParse({ productionId: '' }).success).toBe(false);
    expect(ProduceArticleResponseSchema.safeParse({}).success).toBe(false);
  });
});

describe('andamento da produção', () => {
  const base = {
    productionId: 'prod-1',
    siteId: 'jardim',
    pipelineId: 'example',
    stages: ['research', 'write', 'deliver'],
    completedStages: ['research'],
    contentId: null,
  };
  const queued = { ...base, status: 'queued', completedStages: [], currentStage: null };
  const running = { ...base, status: 'running', currentStage: 'write' };
  const completed = {
    ...base,
    status: 'completed',
    completedStages: ['research', 'write', 'deliver'],
    currentStage: null,
    contentId: 7,
  };
  const stopped = {
    ...base,
    status: 'stopped',
    currentStage: null,
    stopReason: 'cost_ceiling',
    stoppedAtStage: 'write',
  };

  it('cobre os quatro estados', () => {
    expect(PRODUCTION_STATUSES).toEqual(['queued', 'running', 'completed', 'stopped']);
    for (const progress of [queued, running, completed, stopped]) {
      expect(ProductionProgressSchema.parse(progress)).toEqual(progress);
    }
  });

  it.each(PRODUCTION_STOP_REASONS)('aceita a parada por %s', (stopReason) => {
    expect(ProductionProgressSchema.safeParse({ ...stopped, stopReason }).success).toBe(true);
  });

  it('a parada exige o motivo e a etapa em que parou', () => {
    for (const field of ['stopReason', 'stoppedAtStage'] as const) {
      const incomplete: Record<string, unknown> = { ...stopped };
      delete incomplete[field];
      expect(ProductionProgressSchema.safeParse(incomplete).success).toBe(false);
    }
    expect(ProductionProgressSchema.safeParse({ ...stopped, stoppedAtStage: '' }).success).toBe(
      false,
    );
  });

  it('recusa motivo fora da lista ou estado desconhecido', () => {
    expect(
      ProductionProgressSchema.safeParse({ ...stopped, stopReason: 'cancelled' }).success,
    ).toBe(false);
    expect(ProductionProgressSchema.safeParse({ ...running, status: 'paused' }).success).toBe(
      false,
    );
  });

  it('só a produção em curso tem etapa atual', () => {
    expect(ProductionProgressSchema.safeParse({ ...running, currentStage: null }).success).toBe(
      false,
    );
    for (const progress of [queued, completed, stopped]) {
      expect(
        ProductionProgressSchema.safeParse({ ...progress, currentStage: 'write' }).success,
      ).toBe(false);
    }
  });

  it('recusa etapa concluída repetida ou etapa em curso já concluída', () => {
    expect(
      ProductionProgressSchema.safeParse({ ...running, completedStages: ['research', 'research'] })
        .success,
    ).toBe(false);
    expect(
      ProductionProgressSchema.safeParse({ ...running, completedStages: ['research', 'write'] })
        .success,
    ).toBe(false);
    expect(
      ProductionProgressSchema.safeParse({ ...stopped, completedStages: ['research', 'write'] })
        .success,
    ).toBe(false);
  });

  it('exige a lista de etapas, não vazia e sem repetição, nos quatro estados', () => {
    for (const progress of [queued, running, completed, stopped]) {
      const missing: Record<string, unknown> = { ...progress };
      delete missing['stages'];
      expect(ProductionProgressSchema.safeParse(missing).success).toBe(false);
      expect(ProductionProgressSchema.safeParse({ ...progress, stages: [] }).success).toBe(false);
    }
    expect(
      ProductionProgressSchema.safeParse({
        ...running,
        stages: ['research', 'write', 'write', 'deliver'],
      }).success,
    ).toBe(false);
  });

  it('recusa etapa concluída, atual ou da parada fora da lista de etapas', () => {
    expect(
      ProductionProgressSchema.safeParse({ ...running, completedStages: ['review'] }).success,
    ).toBe(false);
    expect(
      ProductionProgressSchema.safeParse({ ...completed, stages: ['research', 'write'] }).success,
    ).toBe(false);
    expect(ProductionProgressSchema.safeParse({ ...running, currentStage: 'review' }).success).toBe(
      false,
    );
    expect(
      ProductionProgressSchema.safeParse({ ...stopped, stoppedAtStage: 'review' }).success,
    ).toBe(false);
  });

  it('recusa conteúdo entregue com id inválido', () => {
    for (const contentId of [0, 1.5, '7']) {
      expect(ProductionProgressSchema.safeParse({ ...completed, contentId }).success).toBe(false);
    }
  });
});

describe('saída da receita de pesquisa do artigo', () => {
  const section = { heading: '  Por que podar  ', points: ['  Estimula a brotação  '] };

  it('tem id próprio', () => {
    expect(RESEARCH_RECIPE_ID).not.toBe(EXAMPLE_RECIPE_ID);
    expect(RESEARCH_RECIPE_ID).not.toBe(BRIEF_SUGGESTIONS_RECIPE_ID);
  });

  it('a receita de escrita tem id próprio, diferente do da pesquisa', () => {
    expect(WRITE_RECIPE_ID).not.toBe(RESEARCH_RECIPE_ID);
  });

  it('aceita o ângulo e as seções com argumentos, sem espaços nas pontas', () => {
    expect(ResearchOutlineSchema.parse({ angle: ' Poda certa ', sections: [section] })).toEqual({
      angle: 'Poda certa',
      sections: [{ heading: 'Por que podar', points: ['Estimula a brotação'] }],
    });
  });

  it('recusa roteiro sem seção, seção sem argumento, listas e textos acima do teto', () => {
    const refuse = (output: unknown) =>
      expect(ResearchOutlineSchema.safeParse(output).success).toBe(false);
    const long = 'a'.repeat(RESEARCH_TEXT_MAX_LENGTH + 1);
    refuse({ angle: 'Poda', sections: [] });
    refuse({ angle: '  ', sections: [section] });
    refuse({ angle: long, sections: [section] });
    refuse({ angle: 'Poda', sections: [{ heading: 'Seção', points: [] }] });
    refuse({ angle: 'Poda', sections: [{ heading: long, points: ['Ponto'] }] });
    refuse({
      angle: 'Poda',
      sections: Array.from({ length: RESEARCH_SECTIONS_MAX_COUNT + 1 }, () => section),
    });
    refuse({
      angle: 'Poda',
      sections: [
        {
          heading: 'Seção',
          points: Array.from({ length: RESEARCH_POINTS_MAX_COUNT + 1 }, () => 'P'),
        },
      ],
    });
    refuse({ angle: 'Poda' });
  });
  it('a saída da receita é o roteiro mais os endereços das páginas usadas, que podem faltar todos', () => {
    const roteiro = { angle: 'Poda certa', sections: [section] };
    expect(
      ResearchRecipeOutputSchema.parse({ ...roteiro, urls: [' https://a.invalid/poda '] }),
    ).toEqual({
      angle: 'Poda certa',
      sections: [{ heading: 'Por que podar', points: ['Estimula a brotação'] }],
      urls: ['https://a.invalid/poda'],
    });
    expect(ResearchRecipeOutputSchema.safeParse({ ...roteiro, urls: [] }).success).toBe(true);
  });

  it('recusa a saída sem a lista de endereços, com endereço vazio ou acima dos tetos', () => {
    const roteiro = { angle: 'Poda certa', sections: [section] };
    const refuse = (output: unknown) =>
      expect(ResearchRecipeOutputSchema.safeParse(output).success).toBe(false);
    refuse(roteiro);
    refuse({ ...roteiro, urls: ['  '] });
    refuse({ ...roteiro, urls: ['a'.repeat(RESEARCH_URL_MAX_LENGTH + 1)] });
    refuse({
      ...roteiro,
      urls: Array.from({ length: RESEARCH_URLS_MAX_COUNT + 1 }, () => 'https://a.invalid'),
    });
    refuse({ angle: 'Poda', sections: [], urls: [] });
  });

  it('o roteiro não guarda os endereços', () => {
    const output = { angle: 'Poda certa', sections: [section], urls: ['https://a.invalid'] };
    expect(ResearchOutlineSchema.parse(output)).not.toHaveProperty('urls');
  });
});

describe('avaliação do artigo', () => {
  it('a receita tem id próprio', () => {
    for (const other of [RESEARCH_RECIPE_ID, WRITE_RECIPE_ID, SEO_RECIPE_ID]) {
      expect(ASSESS_RECIPE_ID).not.toBe(other);
    }
  });

  /** Cópia do objeto sem uma chave. */
  const without = <T extends object>(value: T, key: keyof T) =>
    Object.fromEntries(Object.entries(value).filter(([entry]) => entry !== key));
  const point = {
    verdict: 'atende',
    justification: 'Traz comparação própria entre os modelos.',
    excerpts: ['Testamos os três modelos por uma semana.'],
  };
  const assessment = {
    score: 4,
    criteria: {
      estrutura_blocos: 'Blocos bem divididos, com FAQ no fim.',
      tamanho: 'Dentro da faixa pedida.',
      valor_original: 'Traz teste próprio.',
      trechos_repetidos: 'Nenhum trecho repetido de outra página.',
      links_internos: 'Só links do próprio site.',
    },
    opinion: {
      valor_original: point,
      politicas_anuncios_afiliados: { ...point, verdict: 'inconclusivo' },
      linha_editorial: { verdict: 'nao_avaliado' },
    },
    manipulationSignals: [
      {
        description: 'Promoção de loja fora do contexto do artigo.',
        excerpts: ['Compre já na Loja X com 50% de desconto.'],
      },
    ],
  };

  it('aceita a avaliação com nota, motivos, parecer e sinais', () => {
    expect(ArticleAssessmentSchema.parse(assessment)).toEqual(assessment);
  });

  it('aceita a avaliação sem nenhum sinal de manipulação', () => {
    expect(
      ArticleAssessmentSchema.safeParse({ ...assessment, manipulationSignals: [] }).success,
    ).toBe(true);
  });

  it('aceita as notas inteiras de 1 a 5', () => {
    for (const score of [1, 2, 3, 4, 5]) {
      expect(ArticleAssessmentSchema.safeParse({ ...assessment, score }).success).toBe(true);
    }
  });

  it('recusa nota fora de 1 a 5 ou não inteira', () => {
    for (const score of [0, 6, -1, 3.5, '4', null]) {
      expect(ArticleAssessmentSchema.safeParse({ ...assessment, score }).success).toBe(false);
    }
  });

  it('exige um motivo não vazio para cada um dos cinco critérios', () => {
    expect(ASSESSMENT_CRITERIA).toHaveLength(5);
    for (const criterion of ASSESSMENT_CRITERIA) {
      const criteria = without(assessment.criteria, criterion);
      expect(ArticleAssessmentSchema.safeParse({ ...assessment, criteria }).success).toBe(false);
      const blank = { ...assessment.criteria, [criterion]: '  ' };
      expect(ArticleAssessmentSchema.safeParse({ ...assessment, criteria: blank }).success).toBe(
        false,
      );
    }
  });

  it('exige os três pontos do parecer', () => {
    expect(OPINION_POINT_KEYS).toEqual([
      'valor_original',
      'politicas_anuncios_afiliados',
      'linha_editorial',
    ]);
    for (const key of OPINION_POINT_KEYS) {
      const opinion = without(assessment.opinion, key);
      expect(ArticleAssessmentSchema.safeParse({ ...assessment, opinion }).success).toBe(false);
    }
  });

  it('aceita só os quatro vereditos no ponto do parecer', () => {
    expect(OPINION_VERDICTS).toEqual(['atende', 'nao_atende', 'inconclusivo', 'nao_avaliado']);
    for (const verdict of ['atende', 'nao_atende', 'inconclusivo']) {
      const opinion = { ...assessment.opinion, valor_original: { ...point, verdict } };
      expect(ArticleAssessmentSchema.safeParse({ ...assessment, opinion }).success).toBe(true);
    }
    for (const verdict of ['aprovado', 'reprovado', '']) {
      const opinion = { ...assessment.opinion, valor_original: { ...point, verdict } };
      expect(ArticleAssessmentSchema.safeParse({ ...assessment, opinion }).success).toBe(false);
    }
  });

  it('exige justificativa e ao menos um trecho no ponto avaliado', () => {
    for (const valor_original of [
      without(point, 'justification'),
      { ...point, justification: ' ' },
      without(point, 'excerpts'),
      { ...point, excerpts: [] },
      { ...point, excerpts: [''] },
    ]) {
      const opinion = { ...assessment.opinion, valor_original };
      expect(ArticleAssessmentSchema.safeParse({ ...assessment, opinion }).success).toBe(false);
    }
  });

  it('aceita o ponto não avaliado sem justificativa nem trechos', () => {
    const opinion = { ...assessment.opinion, valor_original: { verdict: 'nao_avaliado' } };
    expect(ArticleAssessmentSchema.safeParse({ ...assessment, opinion }).success).toBe(true);
  });

  it('exige descrição e ao menos um trecho em cada sinal de manipulação', () => {
    for (const signal of [
      { description: '', excerpts: ['Compre já.'] },
      { description: 'Link estranho.', excerpts: [] },
      { description: 'Link estranho.' },
    ]) {
      expect(
        ArticleAssessmentSchema.safeParse({ ...assessment, manipulationSignals: [signal] }).success,
      ).toBe(false);
    }
  });
});

describe('fontes e sugestões do conteúdo', () => {
  const research = {
    siteId: 'site-a',
    contentId: 42,
    sources: [{ title: 'Página', url: 'https://exemplo.com/pagina' }],
    suggestions: [{ kind: 'tag', name: 'Nova tag' }],
  };

  it('aceita as fontes e as sugestões, e as duas listas vazias', () => {
    expect(ContentResearchSchema.parse(research)).toEqual(research);
    expect(
      ContentResearchSchema.safeParse({ ...research, sources: [], suggestions: [] }).success,
    ).toBe(true);
  });

  it('recusa fonte sem endereço e sugestão de tipo desconhecido', () => {
    expect(
      ContentResearchSchema.safeParse({ ...research, sources: [{ title: 'Página', url: '' }] })
        .success,
    ).toBe(false);
    expect(
      ContentResearchSchema.safeParse({
        ...research,
        suggestions: [{ kind: 'series', name: 'Série' }],
      }).success,
    ).toBe(false);
  });
});

describe('configuração do provedor de IA', () => {
  const providers = [
    {
      id: 'anthropic',
      available: true,
      models: [
        {
          id: 'anthropic:claude-haiku-5-5',
          price: { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
        },
        { id: 'anthropic:claude-sonnet-5-5', price: null },
      ],
    },
    { id: 'openai', available: false, models: [] },
    { id: 'openrouter', available: false, models: [] },
  ];
  const choice = {
    provider: 'anthropic',
    defaultModel: 'anthropic:claude-haiku-5-5',
    recipeModels: { 'article-write': 'anthropic:claude-sonnet-5-5' },
  };
  const imageProviders = [
    {
      id: 'openrouter',
      available: true,
      models: [
        { id: 'openrouter:google/gemini-nano-banana-2.1', price: { usdPerImage: 0.0336 } },
        { id: 'openrouter:black-forest-labs/flux-3-1-image', price: null },
      ],
    },
    {
      id: 'google',
      available: false,
      models: [{ id: 'google:gemini-nano-banana-2.1', price: { usdPerImage: 0.0336 } }],
    },
  ];
  const imageChoice = { provider: 'openrouter', model: 'openrouter:google/gemini-nano-banana-2.1' };
  const installationImage = { origin: 'installation', provider: 'fixture', model: 'fixture' };
  const saved = {
    origin: 'saved',
    ...choice,
    image: { origin: 'saved', ...imageChoice },
    savedBy: 'admin@exemplo.com',
    savedAt: '2026-12-08T12:00:00.000Z',
  };

  it('a rota nova é aditiva: a versão do contrato continua 1', () => {
    expect(CONTRACT_VERSION).toBe(1);
  });

  it('aceita a configuração salva, com autor e data, e os três provedores', () => {
    const response = { current: saved, providers, imageProviders };
    expect(SettingsResponseSchema.parse(response)).toEqual(response);
  });

  it('aceita a configuração da instalação, inclusive fixture e modelo fora do catálogo', () => {
    const installation = {
      origin: 'installation',
      provider: 'fixture',
      defaultModel: 'fixture',
      recipeModels: {},
      image: installationImage,
    };
    expect(CurrentSettingsSchema.parse(installation)).toEqual(installation);
    expect(
      CurrentSettingsSchema.safeParse({
        origin: 'installation',
        provider: 'anthropic',
        defaultModel: 'anthropic:modelo-fora-do-catalogo',
        recipeModels: {},
        image: installationImage,
      }).success,
    ).toBe(true);
  });

  it('recusa configuração salva sem autor, sem data ou com fixture como provedor', () => {
    expect(CurrentSettingsSchema.safeParse({ ...saved, savedBy: undefined }).success).toBe(false);
    expect(CurrentSettingsSchema.safeParse({ ...saved, savedAt: undefined }).success).toBe(false);
    expect(CurrentSettingsSchema.safeParse({ ...saved, provider: 'fixture' }).success).toBe(false);
  });

  it('recusa a resposta sem um dos provedores ou fora da ordem', () => {
    expect(
      SettingsResponseSchema.safeParse({
        current: saved,
        providers: providers.slice(0, 2),
        imageProviders,
      }).success,
    ).toBe(false);
    expect(
      SettingsResponseSchema.safeParse({
        current: saved,
        providers: providers.toReversed(),
        imageProviders,
      }).success,
    ).toBe(false);
    expect(providers.map((provider) => provider.id)).toEqual([...SETTINGS_PROVIDERS]);
  });

  it('recusa a resposta sem os provedores de imagem, sem um deles ou fora da ordem', () => {
    const response = { current: saved, providers, imageProviders };
    for (const broken of [undefined, imageProviders.slice(0, 1), imageProviders.toReversed()]) {
      expect(
        SettingsResponseSchema.safeParse({ ...response, imageProviders: broken }).success,
      ).toBe(false);
    }
    expect(imageProviders.map((provider) => provider.id)).toEqual([...IMAGE_SETTINGS_PROVIDERS]);
  });

  it('o preço de imagem é por imagem, e não aceita o formato por token', () => {
    const [openrouter, google] = imageProviders;
    const perToken = { inputUsdPerMillion: 1, outputUsdPerMillion: 2 };
    expect(
      SettingsResponseSchema.safeParse({
        current: saved,
        providers,
        imageProviders: [
          { ...openrouter, models: [{ id: 'openrouter:a/b', price: perToken }] },
          google,
        ],
      }).success,
    ).toBe(false);
  });

  it('a imagem em vigor tem origem própria: salva ou da instalação, que pode ser fixture', () => {
    const fromInstallation = { ...saved, image: installationImage };
    expect(CurrentSettingsSchema.parse(fromInstallation)).toEqual(fromInstallation);
    expect(
      CurrentImageSettingsSchema.safeParse({ ...installationImage, origin: 'saved' }).success,
    ).toBe(false);
    expect(
      CurrentImageSettingsSchema.safeParse({ origin: 'saved', provider: 'anthropic', model: 'x' })
        .success,
    ).toBe(false);
    expect(CurrentSettingsSchema.safeParse({ ...saved, image: undefined }).success).toBe(false);
  });

  it('sem configuração salva, a imagem só pode ser a da instalação', () => {
    expect(
      CurrentSettingsSchema.safeParse({
        origin: 'installation',
        provider: 'fixture',
        defaultModel: 'fixture',
        recipeModels: {},
        image: saved.image,
      }).success,
    ).toBe(false);
  });

  it('o pedido de gravação exige provedor escolhível e e-mail de quem salvou', () => {
    const request = { ...choice, savedBy: 'admin@exemplo.com' };
    expect(SaveSettingsRequestSchema.parse(request)).toEqual(request);
    expect(SaveSettingsRequestSchema.safeParse(choice).success).toBe(false);
    expect(SaveSettingsRequestSchema.safeParse({ ...request, savedBy: 'admin' }).success).toBe(
      false,
    );
    expect(SaveSettingsRequestSchema.safeParse({ ...request, provider: 'fixture' }).success).toBe(
      false,
    );
    expect(SaveSettingsRequestSchema.safeParse({ ...request, defaultModel: '' }).success).toBe(
      false,
    );
  });

  it('o pedido de gravação aceita a escolha de imagem, e continua válido sem ela', () => {
    const request = { ...choice, savedBy: 'admin@exemplo.com' };
    const withImage = { ...request, image: imageChoice };
    expect(SaveSettingsRequestSchema.parse(withImage)).toEqual(withImage);
    expect(SaveSettingsRequestSchema.parse(request)).toEqual(request);
    for (const image of [
      { ...imageChoice, provider: 'fixture' },
      { ...imageChoice, provider: 'anthropic' },
      { ...imageChoice, model: '' },
      { provider: 'google' },
    ]) {
      expect(SaveSettingsRequestSchema.safeParse({ ...request, image }).success).toBe(false);
    }
  });
});
