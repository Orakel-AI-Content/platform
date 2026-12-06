import { ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';
import type { ArticleCorrectOutput } from '../recipes/article-correct.ts';
import { COMMENT_HEADING } from '../recipes/article-correct.ts';
import { EXTRA_INSTRUCTIONS_LABEL, REQUEST_LABEL, type RecipePrompt } from '../recipes/prompt.ts';
import type { Recipe } from '../recipes/recipe.ts';
import { IMAGE_BLOCK, RETURNED_VERSION, textBlock } from '../testing/correction-version.ts';
import { CORRECTION_PIPELINE_ID, correctStage, correctionPipeline } from './correction.ts';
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
  blocks: [textBlock(1, 'Pode no fim do inverno, antes da brotação.'), textBlock(3, 'Igual.')],
};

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
    ...overrides,
  };
}

describe('pipeline de correção', () => {
  it('tem só a etapa correct, por enquanto, e está no registro', () => {
    expect(correctionPipeline.stages.map((stage) => stage.id)).toEqual(['correct']);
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
      blocks: [output.blocks[0], IMAGE_BLOCK, output.blocks[1]],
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
    const wrong = { ...output, blocks: [textBlock(2, 'No lugar da imagem.')] };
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
