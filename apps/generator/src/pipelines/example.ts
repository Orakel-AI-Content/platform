// Pipeline de exemplo (workspace#186): cinco etapas de teste que provam a execução em etapas de
// ponta a ponta, sem as etapas reais do artigo (pesquisa, escrita, SEO, imagens, avaliação).
// `brief` só lê o pedido; `published` lê o publicado do site no Backoffice e grava só as
// contagens (platform#1073); `intro` é paga, pela receita de exemplo; `assemble` junta os
// resultados de `brief` e `intro`; `deliver` monta com eles um artigo de exemplo válido e o
// entrega ao Backoffice, que o cria "em revisão" (platform#1074), com o autor do pedido, quando há.
import { exampleRecipe } from '../recipes/example.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { missingSections } from '../recipes/recipe.ts';
import type { DeliveredContent } from '../backoffice/contents.ts';
import { StageError, type Pipeline, type StageResult } from './pipeline.ts';

export const EXAMPLE_PIPELINE_ID = 'example';

function previousResult(previous: Readonly<Record<string, StageResult>>, id: string): StageResult {
  const result = previous[id];
  if (result === undefined) throw new StageError(`Sem o resultado da etapa ${id}`);
  return result;
}

/** Título do artigo de exemplo: a pauta, cortada para caber num título. */
const TITLE_MAX = 120;

function text(previous: StageResult, field: string, stage: string): string {
  const value = previous[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new StageError(`Resultado da etapa ${stage} sem o campo ${field}`);
  }
  return value.trim();
}

const paragraph = (value: string) => ({
  type: 'paragraph',
  children: [{ type: 'text', text: value }],
});

/**
 * Artigo de exemplo, no formato do `content` da rota interna (`ContentSchema` sem o id): com o
 * autor do pedido (sem ele, sem autor), sem taxonomia, com slug derivado do id da produção, para duas produções do mesmo site não
 * colidirem, e um bloco de texto com a pauta e a apresentação.
 */
export function exampleArticle(
  productionId: number,
  assembled: StageResult,
  publishedAt: Date,
  authorId?: number,
): DeliveredContent {
  const brief = text(assembled, 'brief', 'assemble');
  const intro = text(assembled, 'intro', 'assemble');
  const title = brief.length > TITLE_MAX ? `${brief.slice(0, TITLE_MAX - 1).trimEnd()}…` : brief;
  return {
    kind: 'article',
    slug: `exemplo-producao-${String(productionId)}`,
    title,
    authorIds: authorId === undefined ? [] : [authorId],
    taxonomyIds: [],
    publishedAt: publishedAt.toISOString(),
    blocks: [{ n: 1, type: 'text', content: [paragraph(intro), paragraph(brief)] }],
  };
}

export const examplePipeline: Pipeline = {
  id: EXAMPLE_PIPELINE_ID,
  stages: [
    {
      id: 'brief',
      run: ({ request }) =>
        Promise.resolve({
          brief: request.brief,
          attachments: request.attachments?.length ?? 0,
        }),
    },
    {
      id: 'published',
      run: async ({ readPublished }) => {
        const snapshot = await readPublished();
        return { site: snapshot.header.site, counts: snapshot.end.counts };
      },
    },
    {
      id: 'intro',
      run: async ({ request, callRecipe }) => {
        const missing = missingSections(exampleRecipe, request.profile);
        if (missing.length > 0) {
          throw new StageError(`Perfil sem as seções exigidas: ${missing.join(', ')}`);
        }
        const output = await callRecipe(
          exampleRecipe,
          buildRecipePrompt(exampleRecipe, request.profile, request.extraInstructions),
        );
        return { text: output.text };
      },
    },
    {
      id: 'assemble',
      // Lança na leitura dos resultados: a promessa recusada é o contrato de Stage.run.
      run: ({ previous }) =>
        Promise.resolve(previous).then((results) => ({
          brief: previousResult(results, 'brief').brief,
          intro: previousResult(results, 'intro').text,
        })),
    },
    {
      id: 'deliver',
      run: async ({ productionId, request, previous, deliver }) => {
        const article = exampleArticle(
          productionId,
          previousResult(previous, 'assemble'),
          new Date(),
          request.authorId,
        );
        const { id } = await deliver(article);
        return { contentId: id };
      },
    },
  ],
};
