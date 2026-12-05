import { ProduceArticleRequestSchema, type ResearchRecipeOutput } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';
import { articleResearchRecipe } from '../recipes/article-research.ts';
import { REFERENCES_LABEL, REQUEST_LABEL, type RecipePrompt } from '../recipes/prompt.ts';
import type { Recipe } from '../recipes/recipe.ts';
import { ARTICLE_PIPELINE_ID, articlePipeline, researchStage } from './article.ts';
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
  it('tem só a etapa research, por enquanto, e está no registro', () => {
    expect(articlePipeline.stages.map((stage) => stage.id)).toEqual(['research']);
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
