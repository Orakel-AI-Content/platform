import type { ReadSnapshot } from '@orakel/content-client/v1';
import { BlockSchema, ContentSchema, SlugSchema, type Taxonomy } from '@orakel/content-model/v1';
import {
  ArticleAssessmentSchema,
  ASSESS_RECIPE_ID,
  type ArticleAssessment,
  type ImagePlanRecipeOutput,
  ProduceArticleRequestSchema,
  SEO_RECIPE_ID,
  SEO_TITLE_MAX_LENGTH,
  type SeoRecipeOutput,
  WRITE_RECIPE_ID,
  type ResearchOutline,
  type ResearchRecipeOutput,
} from '@orakel/generator-contract';
import { generateText, Output } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { fixtureModel } from '../llm/fixture.ts';
import { FACTS_HEADING } from '../recipes/article-assess.ts';
import { articleImagePlanRecipe, BODY_IMAGES_HEADING } from '../recipes/article-image-plan.ts';
import { DeliveryRefusedError, type DeliveredContent } from '../backoffice/contents.ts';
import { articleResearchRecipe } from '../recipes/article-research.ts';
import {
  toModelBlock,
  type ArticleWriteOutput,
  type WrittenBlock,
} from '../recipes/article-write.ts';
import {
  EXTRA_INSTRUCTIONS_LABEL,
  REFERENCES_LABEL,
  REQUEST_LABEL,
  type RecipePrompt,
} from '../recipes/prompt.ts';
import type { Recipe } from '../recipes/recipe.ts';
import { CATEGORIES_HEADING, TAGS_HEADING } from '../recipes/article-seo.ts';
import {
  ARTICLE_PIPELINE_ID,
  articlePipeline,
  assessStage,
  imagePlanStage,
  imagesStage,
  ImagesResultSchema,
  deliverStage,
  researchStage,
  ResearchResultSchema,
  seoStage,
  SLUG_MAX_LENGTH,
  titleSlug,
  writeStage,
} from './article.ts';
import { StageError, type StageContext, type WebRead } from './pipeline.ts';
import { getPipeline } from './registry.ts';

const request = ProduceArticleRequestSchema.parse({
  siteId: 'jardim',
  pipelineId: ARTICLE_PIPELINE_ID,
  brief: 'Como podar roseiras no inverno.',
  attachments: ['ANEXO-FICHA da roseira.', 'https://exemplo.invalid/poda'],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
  extraInstructions: 'Tom leve.',
});

const outline: ResearchOutline = {
  angle: 'Poda de inverno sem medo.',
  sections: [{ heading: 'Quando podar', points: ['No fim do inverno, antes da brotação.'] }],
};
const pages = [
  { url: 'https://a.invalid/poda', title: 'Poda de roseiras' },
  { url: 'https://b.invalid/inverno', title: 'Roseiras no inverno' },
];
/** A saída da receita de pesquisa: o roteiro e os endereços que o modelo listou. */
const researched: ResearchRecipeOutput = { ...outline, urls: pages.map(({ url }) => url) };

function context(
  callRecipeWithWeb: StageContext['callRecipeWithWeb'],
  overrides: Partial<StageContext> = {},
): StageContext {
  return {
    productionId: 7,
    request,
    previous: {},
    bodyImagesMax: 2,
    callRecipe: vi.fn(() => Promise.reject(new Error('chamada sem web inesperada'))),
    callRecipeWithWeb,
    generateImage: vi.fn(() => Promise.reject(new Error('imagem inesperada'))),
    readPublished: vi.fn(() => Promise.reject(new Error('leitura do publicado inesperada'))),
    deliver: vi.fn(() => Promise.reject(new Error('entrega inesperada'))),
    deliverVersion: vi.fn(() => Promise.reject(new Error('entrega de versão inesperada'))),
    storeImage: vi.fn(() => Promise.reject(new Error('guarda de imagem inesperada'))),
    ...overrides,
  };
}

/** Leitura externa simulada: guarda a receita e o pedido e devolve a saída e as páginas dadas. */
function webRead(read: WebRead<ResearchRecipeOutput>) {
  const calls: { recipe: Recipe<unknown>; prompt: RecipePrompt }[] = [];
  const fn = (<Output>(recipe: Recipe<Output>, prompt: RecipePrompt) => {
    calls.push({ recipe, prompt });
    return Promise.resolve(read as unknown as WebRead<Output>);
  }) as StageContext['callRecipeWithWeb'];
  return { fn, calls };
}

describe('pipeline do artigo', () => {
  it('tem as etapas research, write, seo, image-plan, images, assess e deliver e está no registro', () => {
    expect(articlePipeline.stages.map((stage) => stage.id)).toEqual([
      'research',
      'write',
      'seo',
      'image-plan',
      'images',
      'assess',
      'deliver',
    ]);
    expect(getPipeline(ARTICLE_PIPELINE_ID)).toEqual({ ok: true, pipeline: articlePipeline });
  });

  it('research grava o roteiro e, como fontes, exatamente as páginas consultadas', async () => {
    const web = webRead({ output: researched, pages });
    const ctx = context(web.fn);

    expect(await researchStage.run(ctx)).toEqual({ outline, sources: pages });
    expect(web.calls).toHaveLength(1);
    expect(web.calls[0]?.recipe).toBe(articleResearchRecipe);
    expect(ctx.callRecipe).not.toHaveBeenCalled();
  });

  it('as fontes não incluem endereço que só aparece na saída do modelo', async () => {
    const cited = {
      angle: 'Veja https://citado.invalid/so-no-texto',
      sections: [{ heading: 'Fonte', points: ['Segundo https://citado.invalid/outro'] }],
      urls: ['https://citado.invalid/so-na-lista'],
    };
    const result = await researchStage.run(context(webRead({ output: cited, pages }).fn));
    expect(result.sources).toEqual(pages);
  });

  it('leva a pauta no bloco do pedido e os anexos no material de consulta, nunca no system', async () => {
    const web = webRead({ output: researched, pages });
    await researchStage.run(context(web.fn));
    const { system, prompt } = web.calls[0]?.prompt ?? { system: '', prompt: '' };

    expect(prompt).toContain(`# ${REQUEST_LABEL}\n${request.brief}`);
    const material = prompt.indexOf(`# ${REFERENCES_LABEL}`);
    expect(material).toBeGreaterThan(-1);
    expect(prompt.indexOf('ANEXO-FICHA')).toBeGreaterThan(material);
    expect(prompt.indexOf('https://exemplo.invalid/poda')).toBeGreaterThan(material);
    expect(system).not.toContain('ANEXO-FICHA');
    expect(system).not.toContain('https://exemplo.invalid/poda');
    expect(system).not.toContain(request.brief);
  });

  it('sem anexos, o pedido não leva o material de consulta', async () => {
    const web = webRead({ output: researched, pages });
    await researchStage.run(context(web.fn, { request: { ...request, attachments: undefined } }));
    expect(web.calls[0]?.prompt.prompt).not.toContain(REFERENCES_LABEL);
  });

  it('sem as seções do perfil que a receita exige, falha com o motivo e sem chamada paga', async () => {
    const callRecipeWithWeb = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    const ctx = context(callRecipeWithWeb, {
      request: { ...request, profile: { theme_audience: 'Quem cuida de jardim' } },
    });

    await expect(researchStage.run(ctx)).rejects.toThrow(
      new StageError('Perfil sem as seções exigidas: editorial_style'),
    );
    expect(callRecipeWithWeb).not.toHaveBeenCalled();
  });

  it('o roteiro gravado só tem o ângulo e as seções, sem os endereços que o modelo listou', async () => {
    const result = await researchStage.run(context(webRead({ output: researched, pages }).fn));
    expect(Object.keys(result.outline as object).sort()).toEqual(['angle', 'sections']);
  });

  it('sem nenhuma página consultada, a etapa falha, mesmo com endereços listados pelo modelo', async () => {
    expect(researched.urls).not.toHaveLength(0);
    const run = researchStage.run(context(webRead({ output: researched, pages: [] }).fn));
    await expect(run).rejects.toThrow(new StageError('Pesquisa sem nenhuma página consultada'));
  });
});

describe('ResearchResultSchema', () => {
  it('com ao menos uma fonte, é válido', () => {
    expect(ResearchResultSchema.safeParse({ outline, sources: pages }).success).toBe(true);
  });

  it('sem nenhuma fonte, é recusado', () => {
    expect(ResearchResultSchema.safeParse({ outline, sources: [] }).success).toBe(false);
  });

  it('sem nenhuma fonte, é recusado mesmo com a marca da antiga pesquisa sem web', () => {
    // Como a etapa o gravava, lido do banco em JSON.
    const stored = { outline, ...(JSON.parse('{"sources":[],"searched":false}') as object) };
    expect(ResearchResultSchema.safeParse(stored).success).toBe(false);
  });
});

describe('etapa write', () => {
  const writeRequest = { ...request, blockTypes: ['text', 'image', 'quote'] };
  const previous = { research: { outline, sources: pages } };
  const paragraph = (href?: string): WrittenBlock => ({
    type: 'text',
    content: [
      { type: 'heading', level: 2, children: [{ type: 'text', text: 'Quando podar' }] },
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'No fim do inverno.' },
          ...(href === undefined
            ? []
            : [
                {
                  type: 'link' as const,
                  href,
                  children: [{ type: 'text' as const, text: 'fonte' }],
                },
              ]),
        ],
      },
    ],
  });
  /** A saída do modelo com os blocos dados, que ele escreve em Markdown. */
  const article = (blocks: WrittenBlock[]): ArticleWriteOutput => ({
    title: 'Poda de roseiras',
    description: 'Como e quando podar.',
    blocks: blocks.map(toModelBlock),
  });

  /** Chamada sem web simulada: guarda a receita e o pedido e devolve a saída dada, se o schema aceitar. */
  function recipeCall(output: ArticleWriteOutput) {
    const calls: { recipe: Recipe<unknown>; prompt: RecipePrompt }[] = [];
    const fn = vi.fn(<Output>(recipe: Recipe<Output>, prompt: RecipePrompt) => {
      calls.push({ recipe, prompt });
      return Promise.resolve(recipe.outputSchema.parse(output));
    }) as unknown as StageContext['callRecipe'];
    return { fn, calls };
  }

  function writeContext(
    callRecipe: StageContext['callRecipe'],
    overrides: Partial<StageContext> = {},
  ) {
    const unexpected = vi.fn(() => Promise.reject(new Error('leitura externa inesperada')));
    return context(unexpected, { request: writeRequest, previous, callRecipe, ...overrides });
  }

  it('grava título, descrição e os blocos numerados, válidos pelo modelo de conteúdo', async () => {
    const quote: WrittenBlock = {
      type: 'quote',
      content: [{ type: 'text', text: 'Pode-se podar.' }],
      sourceUrl: pages[1]?.url ?? '',
    };
    const call = recipeCall(article([paragraph(pages[0]?.url), quote]));
    const ctx = writeContext(call.fn);

    const result = await writeStage.run(ctx);

    expect(result).toEqual({
      title: 'Poda de roseiras',
      description: 'Como e quando podar.',
      blocks: [
        { n: 1, ...paragraph(pages[0]?.url) },
        { n: 2, ...quote },
      ],
    });
    expect((result.blocks as unknown[]).every((b) => BlockSchema.safeParse(b).success)).toBe(true);
    expect(call.calls[0]?.recipe.id).toBe(WRITE_RECIPE_ID);
    expect(ctx.callRecipeWithWeb).not.toHaveBeenCalled();
  });

  it('pede ao modelo um schema só com os tipos do pedido que o motor escreve', async () => {
    const call = recipeCall(article([paragraph()]));
    await writeStage.run(writeContext(call.fn));
    const schema = call.calls[0]?.recipe.outputSchema;
    const faq = { type: 'faq', items: [{ question: 'Q?', answer: [{ type: 'text', text: 'R' }] }] };

    expect(schema?.safeParse(article([paragraph()])).success).toBe(true);
    expect(schema?.safeParse({ ...article([]), blocks: [faq] }).success).toBe(false);
  });

  it('leva roteiro, fontes e tipos no pedido, anexos no material e perfil e instrução extra pela montagem comum', async () => {
    const call = recipeCall(article([paragraph()]));
    await writeStage.run(writeContext(call.fn));
    const { system, prompt } = call.calls[0]?.prompt ?? { system: '', prompt: '' };

    const asked = prompt.indexOf(`# ${REQUEST_LABEL}`);
    const material = prompt.indexOf(`# ${REFERENCES_LABEL}`);
    expect(asked).toBeGreaterThan(-1);
    expect(prompt.indexOf(outline.angle)).toBeGreaterThan(asked);
    expect(prompt.indexOf(pages[0]?.url ?? '')).toBeGreaterThan(asked);
    expect(prompt).toContain('- text\n- quote');
    expect(prompt.indexOf('ANEXO-FICHA')).toBeGreaterThan(material);
    expect(prompt).toContain('Quem cuida de jardim');
    expect(prompt).toContain(`# ${EXTRA_INSTRUCTIONS_LABEL}`);
    expect(prompt).toContain('Tom leve.');
    expect(system).not.toContain('ANEXO-FICHA');
  });

  it.each([
    ['sem a lista de tipos', undefined, 'Pedido sem os tipos de bloco do site'],
    [
      'sem tipo que o motor escreve',
      ['image'],
      'Nenhum tipo de bloco do site é escrito pelo motor: image',
    ],
  ])('%s, falha com o motivo e sem chamada paga', async (_, blockTypes, message) => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    const ctx = writeContext(callRecipe, { request: { ...writeRequest, blockTypes } });

    await expect(writeStage.run(ctx)).rejects.toThrow(new StageError(message));
    expect(callRecipe).not.toHaveBeenCalled();
  });

  it('sem o resultado da pesquisa, falha sem chamada paga', async () => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    await expect(writeStage.run(writeContext(callRecipe, { previous: {} }))).rejects.toThrow(
      StageError,
    );
    expect(callRecipe).not.toHaveBeenCalled();
  });

  it('com link externo fora das fontes da pesquisa, falha', async () => {
    const call = recipeCall(article([paragraph('https://fora.invalid/pagina')]));
    await expect(writeStage.run(writeContext(call.fn))).rejects.toThrow(
      new StageError('Link fora das fontes da pesquisa: https://fora.invalid/pagina'),
    );
  });

  it('com origem de citação fora das fontes, falha', async () => {
    const quote: WrittenBlock = {
      type: 'quote',
      content: [{ type: 'text', text: 'Citação.' }],
      sourceUrl: 'https://fora.invalid/citacao',
    };
    await expect(writeStage.run(writeContext(recipeCall(article([quote])).fn))).rejects.toThrow(
      StageError,
    );
  });
});

describe('etapa seo', () => {
  const written = {
    title: 'Poda de roseiras',
    description: 'Como e quando podar.',
    blocks: [
      {
        n: 1,
        type: 'text',
        content: [{ type: 'paragraph', children: [{ type: 'text', text: 'TEXTO-DO-ARTIGO' }] }],
      },
    ],
  };
  const previous = { research: { outline, sources: pages }, write: written };
  const taxonomies: Taxonomy[] = [
    { id: 4, kind: 'category', slug: 'jardim', name: 'Jardim' },
    { id: 9, kind: 'tag', slug: 'roseiras', name: 'Roseiras' },
    { id: 5, kind: 'series', slug: 'poda', name: 'Série da poda' },
    { id: 7, kind: 'category', slug: 'plantas', name: 'Plantas' },
  ];
  const seo: SeoRecipeOutput = {
    title: 'Poda de roseiras no inverno',
    description: 'Quando e como podar a roseira.',
    categoryIds: [7, 4, 7],
    tagIds: [9],
    suggestions: [
      { kind: 'tag', name: 'Poda' },
      { kind: 'tag', name: 'roseiras' },
    ],
  };

  const published = (list: Taxonomy[]) =>
    vi.fn(() => Promise.resolve({ taxonomies: list } as unknown as ReadSnapshot));

  /** Chamada sem web simulada: guarda a receita e o pedido e devolve a saída, se o schema aceitar. */
  function recipeCall(output: unknown) {
    const calls: { recipe: Recipe<unknown>; prompt: RecipePrompt }[] = [];
    const fn = vi.fn(<Output>(recipe: Recipe<Output>, prompt: RecipePrompt) => {
      calls.push({ recipe, prompt });
      return Promise.resolve(recipe.outputSchema.parse(output));
    }) as unknown as StageContext['callRecipe'];
    return { fn, calls };
  }

  function seoContext(
    callRecipe: StageContext['callRecipe'],
    overrides: Partial<StageContext> = {},
  ) {
    const unexpected = vi.fn(() => Promise.reject(new Error('leitura externa inesperada')));
    return context(unexpected, {
      previous,
      callRecipe,
      readPublished: published(taxonomies),
      ...overrides,
    });
  }

  it('grava o SEO, os ids escolhidos sem repetição e só as sugestões de fato novas', async () => {
    const call = recipeCall(seo);
    const ctx = seoContext(call.fn);

    expect(await seoStage.run(ctx)).toEqual({
      seo: { title: seo.title, description: seo.description },
      categoryIds: [7, 4],
      tagIds: [9],
      suggestions: [{ kind: 'tag', name: 'Poda' }],
    });
    expect(call.calls[0]?.recipe.id).toBe(SEO_RECIPE_ID);
    expect(ctx.callRecipeWithWeb).not.toHaveBeenCalled();
  });

  it('pede ao modelo um schema fechado nos ids do site e nos limites de tamanho', async () => {
    const call = recipeCall(seo);
    await seoStage.run(seoContext(call.fn));
    const schema = call.calls[0]?.recipe.outputSchema;

    expect(schema?.safeParse(seo).success).toBe(true);
    expect(schema?.safeParse({ ...seo, categoryIds: [99] }).success).toBe(false);
    expect(schema?.safeParse({ ...seo, categoryIds: [9] }).success).toBe(false);
    expect(schema?.safeParse({ ...seo, tagIds: [5] }).success).toBe(false);
    const long = { ...seo, title: 'a'.repeat(SEO_TITLE_MAX_LENGTH + 1) };
    expect(schema?.safeParse(long).success).toBe(false);
  });

  it('com id fora do site ou título acima do limite na saída, a etapa não conclui', async () => {
    await expect(
      seoStage.run(seoContext(recipeCall({ ...seo, categoryIds: [99] }).fn)),
    ).rejects.toThrow();
    const long = { ...seo, title: 'a'.repeat(SEO_TITLE_MAX_LENGTH + 1) };
    await expect(seoStage.run(seoContext(recipeCall(long).fn))).rejects.toThrow();
  });

  it('leva o artigo e as categorias e tags no pedido, sem séries', async () => {
    const call = recipeCall(seo);
    await seoStage.run(seoContext(call.fn));
    const { system, prompt } = call.calls[0]?.prompt ?? { system: '', prompt: '' };

    const asked = prompt.indexOf(`# ${REQUEST_LABEL}`);
    expect(asked).toBeGreaterThan(-1);
    expect(prompt.indexOf('TEXTO-DO-ARTIGO')).toBeGreaterThan(asked);
    expect(prompt).toContain(`## ${CATEGORIES_HEADING}\n- 4: Jardim\n- 7: Plantas`);
    expect(prompt).toContain(`## ${TAGS_HEADING}\n- 9: Roseiras`);
    expect(prompt).not.toContain('Série da poda');
    expect(system).not.toContain('TEXTO-DO-ARTIGO');
  });

  it('site sem tag: só aceita a lista de tags vazia', async () => {
    const call = recipeCall({ ...seo, categoryIds: [4], tagIds: [] });
    const ctx = seoContext(call.fn, { readPublished: published(taxonomies.slice(0, 1)) });

    expect((await seoStage.run(ctx)).tagIds).toEqual([]);
    expect(call.calls[0]?.recipe.outputSchema.safeParse(seo).success).toBe(false);
  });

  it('site sem categoria, falha com o motivo e sem chamada paga', async () => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    const ctx = seoContext(callRecipe, {
      readPublished: published(taxonomies.filter((tx) => tx.kind !== 'category')),
    });

    await expect(seoStage.run(ctx)).rejects.toThrow(
      new StageError('Site sem nenhuma categoria: o artigo não tem onde ser classificado'),
    );
    expect(callRecipe).not.toHaveBeenCalled();
  });

  it.each([
    ['ausente', { research: previous.research }],
    ['inválido', { ...previous, write: { title: 'Só o título' } }],
  ])('com o resultado da escrita %s, falha sem chamada paga', async (_, prior) => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    await expect(seoStage.run(seoContext(callRecipe, { previous: prior }))).rejects.toThrow(
      new StageError('Resultado da escrita ausente ou inválido'),
    );
    expect(callRecipe).not.toHaveBeenCalled();
  });

  it('com a leitura do publicado falhando, falha sem chamada paga', async () => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    const readPublished = vi.fn(() => Promise.reject(new StageError('Leitura falhou: network')));
    await expect(seoStage.run(seoContext(callRecipe, { readPublished }))).rejects.toThrow(
      StageError,
    );
    expect(callRecipe).not.toHaveBeenCalled();
  });
});

describe('etapa image-plan', () => {
  const written = {
    title: 'Poda de roseiras',
    description: 'Como e quando podar.',
    blocks: [
      {
        n: 1,
        type: 'text',
        content: [{ type: 'paragraph', children: [{ type: 'text', text: 'TEXTO-DO-ARTIGO' }] }],
      },
      { n: 2, type: 'quote', content: [{ type: 'text', text: 'Pode sem medo.' }] },
    ],
  };
  const previous = { research: { outline, sources: pages }, write: written };
  const profile = {
    theme_audience: 'Quem cuida de jardim',
    editorial_style: 'Didático',
    visual_style: 'ESTILO-VISUAL: fotos claras, luz natural.',
  };
  const imageRequest = { ...request, profile, blockTypes: ['text', 'quote', 'image'] };
  const cover = { prompt: 'Roseira podada no jardim.', alt: 'Roseira recém-podada' };
  const image = { prompt: 'Tesoura cortando um galho.', alt: 'Corte em bisel', afterBlock: 1 };
  const plan: ImagePlanRecipeOutput = { cover, bodyImages: [image] };

  /** Chamada sem web simulada: guarda a receita e o pedido e devolve a saída, se o schema aceitar. */
  function recipeCall(output: unknown) {
    const calls: { recipe: Recipe<unknown>; prompt: RecipePrompt }[] = [];
    const fn = vi.fn(<Output>(recipe: Recipe<Output>, prompt: RecipePrompt) => {
      calls.push({ recipe, prompt });
      return Promise.resolve(recipe.outputSchema.parse(output));
    }) as unknown as StageContext['callRecipe'];
    return { fn, calls };
  }

  function planContext(
    callRecipe: StageContext['callRecipe'],
    overrides: Partial<StageContext> = {},
  ) {
    const unexpected = vi.fn(() => Promise.reject(new Error('leitura externa inesperada')));
    return context(unexpected, { request: imageRequest, previous, callRecipe, ...overrides });
  }

  it('grava a capa e as imagens do corpo, com texto alternativo e posição', async () => {
    const call = recipeCall(plan);
    expect(await imagePlanStage.run(planContext(call.fn))).toEqual({
      cover,
      bodyImages: [image],
    });
    expect(call.calls[0]?.recipe.id).toBe(articleImagePlanRecipe.id);
  });

  it('com mais imagens no corpo que o máximo, a saída é inválida e a etapa não conclui', async () => {
    const three = [image, { ...image, afterBlock: 2 }, { ...image, afterBlock: 1 }];
    const call = recipeCall({ cover, bodyImages: three });
    await expect(imagePlanStage.run(planContext(call.fn, { bodyImagesMax: 2 }))).rejects.toThrow();
    expect(call.calls[0]?.prompt.prompt).toContain(`## ${BODY_IMAGES_HEADING}\nNo máximo 2.`);
  });

  it('com o bloco de imagem fora dos tipos do site, o plano não tem imagem no corpo', async () => {
    const noImage = { ...imageRequest, blockTypes: ['text', 'quote'] };
    const refused = recipeCall(plan);
    await expect(
      imagePlanStage.run(planContext(refused.fn, { request: noImage })),
    ).rejects.toThrow();

    const call = recipeCall({ cover, bodyImages: [] });
    expect(await imagePlanStage.run(planContext(call.fn, { request: noImage }))).toEqual({
      cover,
      bodyImages: [],
    });
    expect(call.calls[0]?.prompt.prompt).toContain(`## ${BODY_IMAGES_HEADING}\nNenhuma`);
  });

  it('com posição que não existe no artigo ou repetida, a etapa falha', async () => {
    for (const bodyImages of [[{ ...image, afterBlock: 9 }], [image, image]]) {
      const run = imagePlanStage.run(planContext(recipeCall({ cover, bodyImages }).fn));
      await expect(run).rejects.toThrow(StageError);
    }
  });

  it('leva o artigo numerado no pedido e o estilo visual do perfil pela montagem comum', async () => {
    const call = recipeCall(plan);
    await imagePlanStage.run(planContext(call.fn));
    const { system, prompt } = call.calls[0]?.prompt ?? { system: '', prompt: '' };
    expect(prompt).toContain('[Bloco 1]\nTEXTO-DO-ARTIGO');
    expect(prompt).toContain('[Bloco 2]\n> Pode sem medo.');
    expect(`${system}\n${prompt}`).toContain('ESTILO-VISUAL');
  });

  it('sem a seção de estilo visual do perfil, falha com o motivo e sem chamada paga', async () => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    const ctx = planContext(callRecipe, {
      request: { ...imageRequest, profile: { theme_audience: 'Quem cuida de jardim' } },
    });
    await expect(imagePlanStage.run(ctx)).rejects.toThrow(
      new StageError('Perfil sem as seções exigidas: visual_style'),
    );
    expect(callRecipe).not.toHaveBeenCalled();
  });

  it('sem o resultado da escrita, falha sem chamada paga', async () => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    const run = imagePlanStage.run(planContext(callRecipe, { previous: {} }));
    await expect(run).rejects.toThrow(new StageError('Resultado da escrita ausente ou inválido'));
    expect(callRecipe).not.toHaveBeenCalled();
  });
});

describe('etapa images', () => {
  const profile = { ...request.profile, visual_style: 'ESTILO-VISUAL: fotos claras.' };
  const cover = { prompt: 'CAPA: roseira podada.', alt: 'Roseira recém-podada' };
  const first = { prompt: 'CORPO-1: tesoura.', alt: 'Corte em bisel', afterBlock: 1 };
  const second = { prompt: 'CORPO-2: galhos.', alt: 'Galhos cortados', afterBlock: 3 };
  const plan: ImagePlanRecipeOutput = { cover, bodyImages: [first, second] };
  const png = { bytes: new Uint8Array([1, 2, 3]), mediaType: 'image/png' };

  /**
   * Geração e guarda simuladas: a imagem cujo pedido contém um texto de `failing` falha com o erro
   * dado (na geração, ou na guarda com `onStore`); as demais viram mídias 101, 102... na ordem.
   */
  function imagesContext(
    failing: Record<string, Error> = {},
    {
      onStore = false,
      previous = { 'image-plan': plan },
    }: { onStore?: boolean; previous?: StageContext['previous'] } = {},
  ) {
    let nextId = 100;
    let current = '';
    const fail = () => Object.entries(failing).find(([marker]) => current.includes(marker))?.[1];
    const generateImage = vi.fn((prompt: string) => {
      current = prompt;
      const error = onStore ? undefined : fail();
      return error === undefined ? Promise.resolve(png) : Promise.reject(error);
    });
    const storeImage = vi.fn(() => {
      const error = onStore ? fail() : undefined;
      nextId += 1;
      return error === undefined ? Promise.resolve({ mediaId: nextId }) : Promise.reject(error);
    });
    const unexpected = vi.fn(() => Promise.reject(new Error('leitura externa inesperada')));
    const ctx = context(unexpected, {
      request: { ...request, profile },
      previous,
      generateImage,
      storeImage,
    });
    return { ctx, generateImage, storeImage };
  }

  it('grava a capa e cada imagem do corpo do plano com o id da mídia e o texto alternativo', async () => {
    const { ctx, storeImage } = imagesContext();
    const result = await imagesStage.run(ctx);
    expect(result).toEqual({
      cover: { mediaId: 101, alt: cover.alt },
      bodyImages: [
        { mediaId: 102, alt: first.alt, afterBlock: 1 },
        { mediaId: 103, alt: second.alt, afterBlock: 3 },
      ],
      failures: [],
    });
    expect(ImagesResultSchema.parse(result)).toEqual(result);
    expect(storeImage).toHaveBeenCalledWith(png);
    expect(ctx.callRecipe).not.toHaveBeenCalled();
  });

  it('pede a capa em 16:9 e o corpo em 4:3, com o estilo visual do perfil no pedido', async () => {
    const { ctx, generateImage } = imagesContext();
    await imagesStage.run(ctx);
    expect(generateImage.mock.calls).toEqual([
      [`${cover.prompt}\n\nEstilo visual: ${profile.visual_style}`, { aspectRatio: '16:9' }],
      [`${first.prompt}\n\nEstilo visual: ${profile.visual_style}`, { aspectRatio: '4:3' }],
      [`${second.prompt}\n\nEstilo visual: ${profile.visual_style}`, { aspectRatio: '4:3' }],
    ]);
  });

  it('sem estilo visual no perfil, o pedido é só a descrição do plano', async () => {
    const { ctx, generateImage } = imagesContext();
    await imagesStage.run({ ...ctx, request });
    expect(generateImage.mock.calls[0]?.[0]).toBe(cover.prompt);
  });

  it('com a geração da capa falhando, conclui sem capa e anota a falha', async () => {
    const { ctx, storeImage } = imagesContext({ CAPA: new StageError('Imagem: prazo estourado') });
    expect(await imagesStage.run(ctx)).toEqual({
      cover: null,
      bodyImages: [
        { mediaId: 101, alt: first.alt, afterBlock: 1 },
        { mediaId: 102, alt: second.alt, afterBlock: 3 },
      ],
      failures: [{ image: 'cover', message: 'Imagem: prazo estourado' }],
    });
    expect(storeImage).toHaveBeenCalledTimes(2);
  });

  it('com a guarda de uma imagem do corpo falhando, conclui com as demais', async () => {
    const { ctx } = imagesContext(
      { 'CORPO-1': new StageError('Envio recusado') },
      { onStore: true },
    );
    expect(await imagesStage.run(ctx)).toEqual({
      cover: { mediaId: 101, alt: cover.alt },
      bodyImages: [{ mediaId: 103, alt: second.alt, afterBlock: 3 }],
      failures: [{ image: 1, message: 'Envio recusado' }],
    });
  });

  it('conclui sem nenhuma imagem quando todas falham, nunca com mais imagens que o plano', async () => {
    const error = new StageError('Imagem: provedor recusou');
    const { ctx } = imagesContext({ CAPA: error, CORPO: error });
    const result = ImagesResultSchema.parse(await imagesStage.run(ctx));
    expect(result.cover).toBeNull();
    expect(result.bodyImages).toEqual([]);
    expect(result.failures.map(({ image }) => image)).toEqual(['cover', 1, 3]);

    const ok = ImagesResultSchema.parse(await imagesStage.run(imagesContext().ctx));
    expect(ok.bodyImages.length).toBeLessThanOrEqual(plan.bodyImages.length);
  });

  it('erro que não é StageError faz a etapa falhar, sem anotar', async () => {
    const { ctx } = imagesContext({ 'CORPO-2': new TypeError('bug') });
    await expect(imagesStage.run(ctx)).rejects.toThrow(new TypeError('bug'));
  });

  it('sem o plano de imagens, falha antes de gerar', async () => {
    const { ctx, generateImage } = imagesContext({}, { previous: {} });
    await expect(imagesStage.run(ctx)).rejects.toThrow(
      new StageError('Resultado do plano de imagens ausente ou inválido'),
    );
    expect(generateImage).not.toHaveBeenCalled();
  });
});

describe('etapa assess', () => {
  const REPEATED = 'A roseira bem podada no fim do inverno floresce mais na primavera.';
  const written = {
    title: 'Poda de roseiras',
    description: 'Como e quando podar.',
    blocks: [
      {
        n: 1,
        type: 'text',
        content: [
          {
            type: 'paragraph',
            children: [
              { type: 'text', text: `TEXTO-DO-ARTIGO. ${REPEATED} ` },
              { type: 'link', href: '/sumiu/', children: [{ type: 'text', text: 'veja' }] },
            ],
          },
        ],
      },
    ],
  };
  const previous = {
    research: { outline, sources: pages },
    write: written,
    seo: { seo: { title: 'T', description: 'D' }, categoryIds: [4], tagIds: [], suggestions: [] },
  };
  const snapshot = {
    config: {},
    contents: [
      {
        id: 3,
        kind: 'article',
        slug: 'adubacao',
        title: 'Adubação',
        authorIds: [],
        taxonomyIds: [],
        publishedAt: '2026-01-01T00:00:00.000Z',
        blocks: [
          {
            n: 1,
            type: 'text',
            content: [{ type: 'paragraph', children: [{ type: 'text', text: REPEATED }] }],
          },
        ],
      },
    ],
    taxonomies: [],
    authors: [],
    redirects: [],
  } as unknown as ReadSnapshot;
  const assessment: ArticleAssessment = {
    score: 1,
    criteria: {
      estrutura_blocos: 'Sem intertítulos.',
      tamanho: 'Curto demais.',
      valor_original: 'Paráfrase.',
      trechos_repetidos: 'Repete o site.',
      links_internos: 'Link quebrado.',
    },
    opinion: {
      valor_original: { verdict: 'nao_atende', justification: 'Paráfrase.', excerpts: ['TEXTO'] },
      politicas_anuncios_afiliados: {
        verdict: 'atende',
        justification: 'Ok.',
        excerpts: ['TEXTO'],
      },
      linha_editorial: { verdict: 'inconclusivo', justification: 'Curto.', excerpts: ['TEXTO'] },
    },
    manipulationSignals: [],
  };

  /** Chamada sem web simulada: guarda a receita e o pedido e devolve a saída, se o schema aceitar. */
  function recipeCall(output: unknown) {
    const calls: { recipe: Recipe<unknown>; prompt: RecipePrompt }[] = [];
    const fn = vi.fn(<Output>(recipe: Recipe<Output>, prompt: RecipePrompt) => {
      calls.push({ recipe, prompt });
      return Promise.resolve(recipe.outputSchema.parse(output));
    }) as unknown as StageContext['callRecipe'];
    return { fn, calls };
  }

  function assessContext(
    callRecipe: StageContext['callRecipe'],
    overrides: Partial<StageContext> = {},
  ) {
    const unexpected = vi.fn(() => Promise.reject(new Error('leitura externa inesperada')));
    return context(unexpected, {
      previous,
      callRecipe,
      readPublished: vi.fn(() => Promise.resolve(snapshot)),
      ...overrides,
    });
  }

  it('em modo fixture, conclui com uma avaliação válida pelo contrato, numa chamada paga', async () => {
    const callRecipe = vi.fn(async <Output>(recipe: Recipe<Output>, prompt: RecipePrompt) => {
      const result = await generateText({
        model: fixtureModel(),
        ...prompt,
        output: Output.object({ schema: recipe.outputSchema, name: recipe.id }),
      });
      return result.output;
    }) as unknown as StageContext['callRecipe'];
    const ctx = assessContext(callRecipe);

    const result = await assessStage.run(ctx);

    expect(ArticleAssessmentSchema.safeParse(result.assessment).success).toBe(true);
    expect(callRecipe).toHaveBeenCalledTimes(1);
    expect(ctx.callRecipeWithWeb).not.toHaveBeenCalled();
    expect(ctx.generateImage).not.toHaveBeenCalled();
  });

  it('com nota 1, grava a avaliação e conclui, sem parar nem reescrever a produção', async () => {
    const call = recipeCall(assessment);
    const ctx = assessContext(call.fn);

    expect(await assessStage.run(ctx)).toEqual({ assessment });
    expect(call.calls).toHaveLength(1);
    expect(call.calls[0]?.recipe.id).toBe(ASSESS_RECIPE_ID);
    expect(ctx.deliver).not.toHaveBeenCalled();
  });

  it('leva ao modelo os fatos calculados sobre o publicado lido pelo readPublished', async () => {
    const call = recipeCall(assessment);
    const ctx = assessContext(call.fn);
    await assessStage.run(ctx);
    const { system, prompt } = call.calls[0]?.prompt ?? { system: '', prompt: '' };

    expect(ctx.readPublished).toHaveBeenCalledTimes(1);
    const asked = prompt.indexOf(`# ${REQUEST_LABEL}`);
    expect(prompt.indexOf('TEXTO-DO-ARTIGO')).toBeGreaterThan(asked);
    expect(prompt).toContain(`## ${FACTS_HEADING}`);
    expect(prompt).toContain('- Palavras no corpo: 14');
    expect(prompt).toContain('  - /sumiu/: não leva a nenhuma página do site');
    expect(prompt).toContain(`  - "${REPEATED}" (já publicado em /adubacao/)`);
    expect(system).not.toContain('TEXTO-DO-ARTIGO');
  });

  it('leva as fontes da pesquisa e os anexos no material de consulta, nunca no system', async () => {
    const call = recipeCall(assessment);
    await assessStage.run(assessContext(call.fn));
    const { system, prompt } = call.calls[0]?.prompt ?? { system: '', prompt: '' };

    const material = prompt.indexOf(`# ${REFERENCES_LABEL}`);
    expect(material).toBeGreaterThan(prompt.indexOf(`## ${FACTS_HEADING}`));
    expect(prompt.indexOf('https://a.invalid/poda')).toBeGreaterThan(material);
    expect(prompt.indexOf('ANEXO-FICHA')).toBeGreaterThan(material);
    expect(prompt).toContain(`# ${EXTRA_INSTRUCTIONS_LABEL}`);
    expect(system).not.toContain('ANEXO-FICHA');
    expect(system).not.toContain('https://a.invalid/poda');
  });

  it('sem as seções do perfil que a receita exige, falha com o motivo e sem chamada paga', async () => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    const ctx = assessContext(callRecipe, {
      request: { ...request, profile: { theme_audience: 'Quem cuida de jardim' } },
    });

    await expect(assessStage.run(ctx)).rejects.toThrow(
      new StageError('Perfil sem as seções exigidas: editorial_style'),
    );
    expect(callRecipe).not.toHaveBeenCalled();
    expect(ctx.readPublished).not.toHaveBeenCalled();
  });

  it.each([
    [
      'da escrita ausente',
      { research: previous.research },
      'Resultado da escrita ausente ou inválido',
    ],
    ['da pesquisa ausente', { write: written }, 'Resultado da pesquisa ausente ou inválido'],
  ])('com o resultado %s, falha sem chamada paga', async (_, prior, message) => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    await expect(assessStage.run(assessContext(callRecipe, { previous: prior }))).rejects.toThrow(
      new StageError(message),
    );
    expect(callRecipe).not.toHaveBeenCalled();
  });

  it('com a leitura do publicado falhando, falha sem chamada paga', async () => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    const readPublished = vi.fn(() => Promise.reject(new StageError('Leitura falhou: network')));
    await expect(assessStage.run(assessContext(callRecipe, { readPublished }))).rejects.toThrow(
      StageError,
    );
    expect(callRecipe).not.toHaveBeenCalled();
  });
});

describe('slug do título', () => {
  it('vira kebab-case, sem acentos nem pontuação', () => {
    expect(titleSlug('  Poda de Roseiras: quando & como (no inverno)?  ')).toBe(
      'poda-de-roseiras-quando-como-no-inverno',
    );
    expect(titleSlug('Ação, coração e pão de 2026')).toBe('acao-coracao-e-pao-de-2026');
  });

  it('corta no limite, sem terminar em hífen', () => {
    const slug = titleSlug(`${'a'.repeat(SLUG_MAX_LENGTH - 1)} bcd`);
    expect(slug).toBe('a'.repeat(SLUG_MAX_LENGTH - 1));
    expect(titleSlug('palavra '.repeat(40)).length).toBeLessThanOrEqual(SLUG_MAX_LENGTH);
  });

  it.each(['¿¡!?', '日本語', '—', '   '])(
    'título sem letra nem número aproveitável (%j) ainda dá um slug válido',
    (title) => {
      expect(SlugSchema.safeParse(titleSlug(title)).success).toBe(true);
    },
  );
});

describe('etapa deliver', () => {
  const written = {
    title: 'Poda de roseiras no inverno',
    description: 'Como e quando podar.',
    blocks: [
      {
        n: 1,
        type: 'text',
        content: [{ type: 'paragraph', children: [{ type: 'text', text: 'TEXTO-DO-ARTIGO' }] }],
      },
      {
        n: 2,
        type: 'faq',
        items: [
          { question: 'Quando podar?', answer: [{ type: 'text', text: 'No fim do inverno.' }] },
        ],
      },
    ],
  };
  const seo = {
    seo: { title: 'Poda de roseiras: guia de inverno', description: 'Quando e como podar.' },
    categoryIds: [7, 4],
    tagIds: [9],
    suggestions: [{ kind: 'tag', name: 'Poda' }],
  };
  const assessment: ArticleAssessment = {
    score: 3,
    criteria: {
      estrutura_blocos: 'Boa.',
      tamanho: 'Curto.',
      valor_original: 'Pouco.',
      trechos_repetidos: 'Nenhum.',
      links_internos: 'Ok.',
    },
    opinion: {
      valor_original: { verdict: 'inconclusivo', justification: 'Pouco.', excerpts: ['TEXTO'] },
      politicas_anuncios_afiliados: {
        verdict: 'atende',
        justification: 'Ok.',
        excerpts: ['TEXTO'],
      },
      linha_editorial: { verdict: 'atende', justification: 'Ok.', excerpts: ['TEXTO'] },
    },
    manipulationSignals: [],
  };
  const images = { cover: null, bodyImages: [], failures: [] };
  const previous = {
    research: { outline, sources: pages },
    write: written,
    seo,
    images,
    assess: { assessment },
  };
  const withImages = {
    cover: { mediaId: 40, alt: 'Roseira podada no jardim' },
    bodyImages: [
      { mediaId: 41, alt: 'Tesoura cortando um galho', afterBlock: 1 },
      { mediaId: 42, alt: 'Roseira brotando', afterBlock: 2 },
    ],
    failures: [],
  };
  const slugInUse = () =>
    new DeliveryRefusedError('Entrega recusada (422) [content.slug_in_use]', 422, [
      'content.slug_in_use',
    ]);

  function deliverContext(deliver: StageContext['deliver'], overrides: Partial<StageContext> = {}) {
    const unexpected = vi.fn(() => Promise.reject(new Error('leitura externa inesperada')));
    return context(unexpected, {
      request: { ...request, authorId: 12, blockTypes: ['text', 'faq', 'image'] },
      previous,
      deliver,
      ...overrides,
    });
  }

  it('entrega o artigo da escrita com o SEO, as taxonomias, o autor e o slug do título', async () => {
    const deliver = vi.fn<StageContext['deliver']>(() => Promise.resolve({ id: 321 }));

    expect(await deliverStage.run(deliverContext(deliver))).toEqual({ contentId: 321 });

    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver.mock.calls[0]?.[1]).toEqual(assessment);
    const content = deliver.mock.calls[0]?.[0] as DeliveredContent;
    expect(content).toMatchObject({
      kind: 'article',
      slug: 'poda-de-roseiras-no-inverno',
      title: written.title,
      description: written.description,
      authorIds: [12],
      taxonomyIds: [7, 4, 9],
      seo: seo.seo,
      blocks: written.blocks,
    });
    expect(content).not.toHaveProperty('suggestions');
    expect(content).not.toHaveProperty('coverMediaId');
    expect(ContentSchema.safeParse({ id: 1, ...content }).success).toBe(true);
  });

  it('entrega a capa com o texto alternativo e cada imagem do corpo depois do bloco do plano', async () => {
    const deliver = vi.fn<StageContext['deliver']>(() => Promise.resolve({ id: 9 }));
    await deliverStage.run(
      deliverContext(deliver, { previous: { ...previous, images: withImages } }),
    );

    const content = deliver.mock.calls[0]?.[0] as DeliveredContent;
    expect(content).toMatchObject({ coverMediaId: 40, coverAlt: 'Roseira podada no jardim' });
    expect(content.blocks).toEqual([
      { ...written.blocks[0], n: 1 },
      { n: 2, type: 'image', mediaId: 41, alt: 'Tesoura cortando um galho' },
      { ...written.blocks[1], n: 3 },
      { n: 4, type: 'image', mediaId: 42, alt: 'Roseira brotando' },
    ]);
    expect(ContentSchema.safeParse({ id: 1, ...content }).success).toBe(true);
  });

  it('com a capa nula, entrega sem capa e com as imagens do corpo', async () => {
    const deliver = vi.fn<StageContext['deliver']>(() => Promise.resolve({ id: 9 }));
    const noCover = {
      ...withImages,
      cover: null,
      failures: [{ image: 'cover', message: 'Geração recusada' }],
    };
    expect(
      await deliverStage.run(
        deliverContext(deliver, { previous: { ...previous, images: noCover } }),
      ),
    ).toEqual({ contentId: 9 });

    const content = deliver.mock.calls[0]?.[0] as DeliveredContent;
    expect(content).not.toHaveProperty('coverMediaId');
    expect(content).not.toHaveProperty('coverAlt');
    expect(content.blocks.filter((block) => block.type === 'image')).toHaveLength(2);
    expect(ContentSchema.safeParse({ id: 1, ...content }).success).toBe(true);
  });

  it.each([
    ['sem o bloco image', ['text', 'faq']],
    ['sem os tipos de bloco', undefined],
  ])('com o pedido %s, entrega a capa e nenhum bloco de imagem', async (_, blockTypes) => {
    const deliver = vi.fn<StageContext['deliver']>(() => Promise.resolve({ id: 9 }));
    await deliverStage.run(
      deliverContext(deliver, {
        request: { ...request, ...(blockTypes === undefined ? {} : { blockTypes }) },
        previous: { ...previous, images: withImages },
      }),
    );

    const content = deliver.mock.calls[0]?.[0] as DeliveredContent;
    expect(content).toMatchObject({ coverMediaId: 40, blocks: written.blocks });
  });

  it('sem autor no pedido, entrega sem autor', async () => {
    const deliver = vi.fn<StageContext['deliver']>(() => Promise.resolve({ id: 1 }));
    await deliverStage.run(deliverContext(deliver, { request }));
    expect(deliver.mock.calls[0]?.[0]).toMatchObject({ authorIds: [] });
  });

  it('com o slug em uso, entrega de novo com o id da produção no fim do slug', async () => {
    const deliver = vi
      .fn<StageContext['deliver']>()
      .mockRejectedValueOnce(slugInUse())
      .mockResolvedValueOnce({ id: 55 });

    expect(await deliverStage.run(deliverContext(deliver))).toEqual({ contentId: 55 });

    expect(deliver).toHaveBeenCalledTimes(2);
    const [first, second] = deliver.mock.calls.map(([content]) => content);
    expect(second).toEqual({ ...first, slug: 'poda-de-roseiras-no-inverno-7' });
    expect(deliver.mock.calls.map(([, sent]) => sent)).toEqual([assessment, assessment]);
    expect(SlugSchema.safeParse(second?.slug).success).toBe(true);
  });

  it('com o slug sufixado também em uso, a etapa falha', async () => {
    const deliver = vi.fn<StageContext['deliver']>(() => Promise.reject(slugInUse()));
    await expect(deliverStage.run(deliverContext(deliver))).rejects.toThrow(DeliveryRefusedError);
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      'outro código',
      new DeliveryRefusedError('recusada (422) [schema.too_small]', 422, ['schema.too_small']),
    ],
    [
      'slug em uso junto de outro código',
      new DeliveryRefusedError('recusada (422)', 422, ['content.slug_in_use', 'reference.missing']),
    ],
    ['Backoffice fora do ar', new StageError('Backoffice inacessível (rede)')],
  ])('recusa por %s falha a etapa sem segunda entrega', async (_, error) => {
    const deliver = vi.fn<StageContext['deliver']>(() => Promise.reject(error));
    await expect(deliverStage.run(deliverContext(deliver))).rejects.toBe(error);
    expect(deliver).toHaveBeenCalledOnce();
  });

  it.each([
    ['escrita', { research: previous.research, seo, assess: previous.assess }],
    ['SEO', { research: previous.research, write: written, assess: previous.assess }],
    ['avaliação', { research: previous.research, write: written, seo, images }],
    ['imagens', { research: previous.research, write: written, seo, assess: previous.assess }],
    ['imagens fora do schema', { ...previous, images: { cover: { mediaId: 0, alt: '' } } }],
    ['avaliação fora do contrato', { ...previous, assess: { assessment: { score: 9 } } }],
    ['SEO sem categoria', { ...previous, seo: { ...seo, categoryIds: [] } }],
  ])('sem o resultado de %s válido, falha sem entregar', async (_, results) => {
    const deliver = vi.fn<StageContext['deliver']>(() => Promise.resolve({ id: 1 }));
    await expect(deliverStage.run(deliverContext(deliver, { previous: results }))).rejects.toThrow(
      StageError,
    );
    expect(deliver).not.toHaveBeenCalled();
  });

  it('sem o resultado da avaliação, falha com esse motivo e nada é entregue', async () => {
    const deliver = vi.fn<StageContext['deliver']>(() => Promise.resolve({ id: 1 }));
    const withoutAssessment = { research: previous.research, write: written, seo, images };
    await expect(
      deliverStage.run(deliverContext(deliver, { previous: withoutAssessment })),
    ).rejects.toThrow('Resultado da avaliação ausente ou inválido');
    expect(deliver).not.toHaveBeenCalled();
  });
});
