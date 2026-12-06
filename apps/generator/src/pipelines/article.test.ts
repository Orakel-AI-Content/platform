import { BlockSchema } from '@orakel/content-model/v1';
import {
  ProduceArticleRequestSchema,
  WRITE_RECIPE_ID,
  type ResearchRecipeOutput,
} from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';
import { articleResearchRecipe } from '../recipes/article-research.ts';
import type { ArticleWriteOutput, WrittenBlock } from '../recipes/article-write.ts';
import {
  EXTRA_INSTRUCTIONS_LABEL,
  REFERENCES_LABEL,
  REQUEST_LABEL,
  type RecipePrompt,
} from '../recipes/prompt.ts';
import type { Recipe } from '../recipes/recipe.ts';
import { ARTICLE_PIPELINE_ID, articlePipeline, researchStage, writeStage } from './article.ts';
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

const outline: ResearchRecipeOutput = {
  angle: 'Poda de inverno sem medo.',
  sections: [{ heading: 'Quando podar', points: ['No fim do inverno, antes da brotação.'] }],
};
const pages = [
  { url: 'https://a.invalid/poda', title: 'Poda de roseiras' },
  { url: 'https://b.invalid/inverno', title: 'Roseiras no inverno' },
];

function context(
  callRecipeWithWeb: StageContext['callRecipeWithWeb'],
  overrides: Partial<StageContext> = {},
): StageContext {
  return {
    productionId: 7,
    request,
    previous: {},
    callRecipe: vi.fn(() => Promise.reject(new Error('chamada sem web inesperada'))),
    callRecipeWithWeb,
    generateImage: vi.fn(() => Promise.reject(new Error('imagem inesperada'))),
    readPublished: vi.fn(() => Promise.reject(new Error('leitura do publicado inesperada'))),
    deliver: vi.fn(() => Promise.reject(new Error('entrega inesperada'))),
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
  it('tem as etapas research e write, por enquanto, e está no registro', () => {
    expect(articlePipeline.stages.map((stage) => stage.id)).toEqual(['research', 'write']);
    expect(getPipeline(ARTICLE_PIPELINE_ID)).toEqual({ ok: true, pipeline: articlePipeline });
  });

  it('research grava o roteiro e, como fontes, exatamente as páginas consultadas', async () => {
    const web = webRead({ output: outline, pages });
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
    };
    const result = await researchStage.run(context(webRead({ output: cited, pages }).fn));
    expect(result.sources).toEqual(pages);
  });

  it('leva a pauta no bloco do pedido e os anexos no material de consulta, nunca no system', async () => {
    const web = webRead({ output: outline, pages });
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
    const web = webRead({ output: outline, pages });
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

  it('sem nenhuma página consultada, a etapa falha', async () => {
    const run = researchStage.run(context(webRead({ output: outline, pages: [] }).fn));
    await expect(run).rejects.toThrow(StageError);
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
  const article = (blocks: WrittenBlock[]): ArticleWriteOutput => ({
    title: 'Poda de roseiras',
    description: 'Como e quando podar.',
    blocks,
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
