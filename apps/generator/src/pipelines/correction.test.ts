import type { ReadSnapshot } from '@orakel/content-client/v1';
import { ProduceArticleRequestSchema, type ArticleAssessment } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';
import { DeliveryRefusedError } from '../backoffice/contents.ts';
import { FACTS_HEADING, articleAssessRecipe } from '../recipes/article-assess.ts';
import { ARTICLE_HEADING } from '../recipes/article-seo.ts';
import type { ArticleCorrectOutput } from '../recipes/article-correct.ts';
import { COMMENT_HEADING } from '../recipes/article-correct.ts';
import { EXTRA_INSTRUCTIONS_LABEL, REQUEST_LABEL, type RecipePrompt } from '../recipes/prompt.ts';
import type { Recipe } from '../recipes/recipe.ts';
import { IMAGE_BLOCK, RETURNED_VERSION, textBlock } from '../testing/correction-version.ts';
import { assessStage as articleAssessStage } from './article.ts';
import {
  assessStage,
  CORRECTION_PIPELINE_ID,
  correctStage,
  correctionPipeline,
  deliverStage,
} from './correction.ts';
import { StageError, type StageContext } from './pipeline.ts';
import { getPipeline } from './registry.ts';

const request = ProduceArticleRequestSchema.parse({
  siteId: 'jardim',
  pipelineId: CORRECTION_PIPELINE_ID,
  brief: 'Poda de roseiras',
  blockTypes: ['text', 'image', 'faq'],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
  extraInstructions: 'Tom leve.',
  correction: {
    contentId: 12,
    baseVersion: 3,
    comment: 'Diga quando podar, antes da brotação.',
    version: RETURNED_VERSION,
  },
});

const output: ArticleCorrectOutput = {
  title: 'Poda de roseiras antes da brotação',
  description: 'Quando e como podar.',
  blocks: [
    { n: 1, type: 'text', markdown: 'Pode no fim do inverno, antes da brotação.' },
    { n: 3, type: 'text', markdown: 'Igual.' },
  ],
};

/** Os blocos da saída acima, já convertidos ao modelo de conteúdo, como a etapa os grava. */
const WRITTEN = [
  textBlock(1, 'Pode no fim do inverno, antes da brotação.'),
  textBlock(3, 'Igual.'),
];

/** Chamada paga simulada: guarda a receita e o pedido e devolve a saída dada. */
function recipeCall(result: unknown) {
  const calls: { recipe: Recipe<unknown>; prompt: RecipePrompt }[] = [];
  const fn = vi.fn(<Output>(recipe: Recipe<Output>, prompt: RecipePrompt) => {
    calls.push({ recipe, prompt });
    return Promise.resolve(result as Output);
  }) as StageContext['callRecipe'];
  return { fn, calls };
}

function context(overrides: Partial<StageContext> = {}): StageContext {
  return {
    productionId: 9,
    request,
    previous: {},
    bodyImagesMax: 2,
    callRecipe: recipeCall(output).fn,
    callRecipeWithWeb: vi.fn(() => Promise.reject(new Error('leitura da web inesperada'))),
    generateImage: vi.fn(() => Promise.reject(new Error('imagem inesperada'))),
    storeImage: vi.fn(() => Promise.reject(new Error('guarda de imagem inesperada'))),
    readPublished: vi.fn(() => Promise.reject(new Error('leitura do publicado inesperada'))),
    deliver: vi.fn(() => Promise.reject(new Error('entrega inesperada'))),
    deliverVersion: vi.fn(() => Promise.reject(new Error('entrega de versão inesperada'))),
    ...overrides,
  };
}

describe('pipeline de correção', () => {
  it('tem as etapas correct, assess e deliver e está no registro', () => {
    expect(correctionPipeline.stages.map((stage) => stage.id)).toEqual([
      'correct',
      'assess',
      'deliver',
    ]);
    expect(getPipeline(CORRECTION_PIPELINE_ID)).toEqual({
      ok: true,
      pipeline: correctionPipeline,
    });
  });

  it('grava o artigo corrigido com a imagem na posição e o resto da versão', async () => {
    const call = recipeCall(output);
    const result = await correctStage.run(context({ callRecipe: call.fn }));

    expect(result).toEqual({
      ...RETURNED_VERSION,
      title: output.title,
      description: output.description,
      blocks: [WRITTEN[0], IMAGE_BLOCK, WRITTEN[1]],
    });
    expect(call.calls).toHaveLength(1);
  });

  it('a imagem não vai ao modelo; comentário e artigo vão no pedido, nunca no system', async () => {
    const call = recipeCall(output);
    await correctStage.run(context({ callRecipe: call.fn }));
    const { system, prompt } = call.calls[0]?.prompt ?? { system: '', prompt: '' };

    expect(prompt).toContain(
      `# ${REQUEST_LABEL}\n## ${COMMENT_HEADING}\n${request.correction?.comment ?? ''}`,
    );
    expect(prompt).toContain('Use tesoura limpa.');
    expect(prompt).toContain(`# ${EXTRA_INSTRUCTIONS_LABEL}`);
    expect(prompt).not.toContain(String(IMAGE_BLOCK.mediaId));
    expect(prompt).not.toContain(IMAGE_BLOCK.alt);
    expect(system).not.toContain('Diga quando podar');
  });

  it('pede ao modelo um schema só com os tipos do pedido que o motor escreve', async () => {
    const call = recipeCall(output);
    await correctStage.run(context({ callRecipe: call.fn }));
    const schema = call.calls[0]?.recipe.outputSchema;

    expect(schema?.safeParse(output).success).toBe(true);
    expect(schema?.safeParse({ ...output, blocks: [{ type: 'toc' }] }).success).toBe(false);
  });

  it('número de bloco que não é de bloco escrito da versão faz a etapa falhar', async () => {
    const wrong = { ...output, blocks: [{ n: 2, type: 'text', markdown: 'No lugar da imagem.' }] };
    await expect(
      correctStage.run(context({ callRecipe: recipeCall(wrong).fn })),
    ).rejects.toBeInstanceOf(StageError);
  });

  it.each([
    ['sem a lista de tipos', { blockTypes: undefined }],
    ['sem nenhum tipo escrito pelo motor', { blockTypes: ['image'] }],
    ['sem as seções do perfil exigidas', { profile: { theme_audience: 'Jardim' } }],
    ['sem os dados da correção', { correction: undefined }],
    [
      'com a versão fora do modelo de conteúdo',
      { correction: { ...request.correction!, version: { blocks: [{ n: 1, type: 'text' }] } } },
    ],
  ])('%s, falha antes da chamada paga', async (_, change) => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    await expect(
      correctStage.run(context({ callRecipe, request: { ...request, ...change } })),
    ).rejects.toBeInstanceOf(StageError);
    expect(callRecipe).not.toHaveBeenCalled();
  });
});

/** O artigo corrigido, como a etapa `correct` o grava. */
const corrected = {
  ...RETURNED_VERSION,
  title: output.title,
  description: output.description,
  blocks: [WRITTEN[0], IMAGE_BLOCK, WRITTEN[1]],
};

const assessment: ArticleAssessment = {
  score: 5,
  criteria: {
    estrutura_blocos: 'Organizado.',
    tamanho: 'Adequado.',
    valor_original: 'Original.',
    trechos_repetidos: 'Nenhum.',
    links_internos: 'Nenhum.',
  },
  opinion: {
    valor_original: { verdict: 'atende', justification: 'Ok.', excerpts: ['Pode'] },
    politicas_anuncios_afiliados: { verdict: 'atende', justification: 'Ok.', excerpts: ['Pode'] },
    linha_editorial: { verdict: 'atende', justification: 'Ok.', excerpts: ['Pode'] },
  },
  manipulationSignals: [],
};

const snapshot = {
  config: {},
  contents: [],
  taxonomies: [],
  authors: [],
  redirects: [],
} as unknown as ReadSnapshot;

describe('etapa assess da correção', () => {
  function assessContext(overrides: Partial<StageContext> = {}) {
    return context({
      previous: { correct: corrected },
      readPublished: vi.fn(() => Promise.resolve(snapshot)),
      ...overrides,
    });
  }

  it('avalia o artigo corrigido com a mesma receita e a mesma versão do pipeline article', async () => {
    const call = recipeCall(assessment);
    expect(await assessStage.run(assessContext({ callRecipe: call.fn }))).toEqual({ assessment });

    // A do `article`, com os resultados da pesquisa e da escrita, para comparar a receita chamada.
    const article = recipeCall(assessment);
    await articleAssessStage.run(
      assessContext({
        callRecipe: article.fn,
        previous: {
          research: {
            outline: { angle: 'A', sections: [{ heading: 'H', points: ['P'] }] },
            sources: [{ url: 'https://a.invalid/poda', title: 'Poda' }],
          },
          write: { title: 'T', description: 'D', blocks: [textBlock(1, 'Texto.')] },
        },
      }),
    );

    expect(call.calls).toHaveLength(1);
    expect(call.calls[0]?.recipe).toBe(articleAssessRecipe);
    expect(article.calls[0]?.recipe).toBe(call.calls[0]?.recipe);
    expect(assessStage.id).toBe(articleAssessStage.id);
  });

  it('leva ao pedido o artigo corrigido e os fatos, sem a imagem, sem fontes e com os anexos', async () => {
    const call = recipeCall(assessment);
    await assessStage.run(
      assessContext({
        callRecipe: call.fn,
        request: { ...request, attachments: ['ANEXO-FICHA'] },
      }),
    );
    const { system, prompt } = call.calls[0]?.prompt ?? { system: '', prompt: '' };

    expect(prompt).toContain(`## ${ARTICLE_HEADING}\nTítulo: ${output.title}`);
    expect(prompt).toContain('Pode no fim do inverno, antes da brotação.');
    expect(prompt).toContain(`## ${FACTS_HEADING}`);
    expect(prompt).toContain('- Blocos: 2 (text: 2)');
    expect(prompt).toContain('ANEXO-FICHA');
    expect(prompt).not.toContain(IMAGE_BLOCK.alt);
    expect(prompt).not.toContain('Fontes consultadas pela pesquisa');
    expect(system).not.toContain('ANEXO-FICHA');
  });

  it('versão sem descrição também é avaliada', async () => {
    const call = recipeCall(assessment);
    const withoutDescription: Record<string, unknown> = { ...corrected };
    delete withoutDescription.description;
    const ctx = assessContext({ callRecipe: call.fn, previous: { correct: withoutDescription } });

    expect(await assessStage.run(ctx)).toEqual({ assessment });
  });

  it.each([
    ['sem o resultado da correção', { previous: {} }],
    ['com o resultado da correção fora do modelo de conteúdo', { previous: { correct: {} } }],
    [
      'sem nenhum bloco escrito pelo motor no artigo corrigido',
      { previous: { correct: { ...corrected, blocks: [IMAGE_BLOCK] } } },
    ],
    [
      'sem as seções do perfil exigidas',
      { request: { ...request, profile: { theme_audience: 'Jardim' } } },
    ],
  ])('%s, falha antes da chamada paga', async (_, overrides) => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    await expect(
      assessStage.run(assessContext({ callRecipe, ...overrides })),
    ).rejects.toBeInstanceOf(StageError);
    expect(callRecipe).not.toHaveBeenCalled();
  });
});

describe('etapa deliver da correção', () => {
  const previous = { correct: corrected, assess: { assessment } };

  it('entrega o artigo corrigido e a avaliação e grava o contentId, sem chamada paga', async () => {
    const callRecipe = vi.fn(() => Promise.reject(new Error('chamada paga inesperada')));
    const deliverVersion = vi.fn<StageContext['deliverVersion']>(() => Promise.resolve({ id: 12 }));
    const ctx = context({ previous, callRecipe, deliverVersion });

    expect(await deliverStage.run(ctx)).toEqual({ contentId: 12 });
    expect(deliverVersion).toHaveBeenCalledExactlyOnceWith({ content: corrected, assessment });
    expect(callRecipe).not.toHaveBeenCalled();
    expect(ctx.deliver).not.toHaveBeenCalled();
  });

  it('a recusa por versão-base desatualizada faz a etapa falhar com esse motivo', async () => {
    const refused = new DeliveryRefusedError(
      'Entrega da versão do conteúdo 12 ao site jardim recusada (409): versão-base 3 desatualizada',
      409,
      ['content.base_outdated'],
    );
    const deliverVersion = vi.fn(() => Promise.reject(refused));

    await expect(deliverStage.run(context({ previous, deliverVersion }))).rejects.toBe(refused);
    expect(deliverVersion).toHaveBeenCalledOnce();
  });

  it.each([
    ['sem o resultado da correção', { assess: { assessment } }],
    ['sem o resultado da avaliação', { correct: corrected }],
    [
      'com a avaliação fora do contrato',
      { correct: corrected, assess: { assessment: { ...assessment, score: 9 } } },
    ],
  ])('%s, falha sem entregar', async (_, prior) => {
    const deliverVersion = vi.fn(() => Promise.reject(new Error('entrega inesperada')));
    await expect(
      deliverStage.run(context({ previous: prior, deliverVersion })),
    ).rejects.toBeInstanceOf(StageError);
    expect(deliverVersion).not.toHaveBeenCalled();
  });
});
