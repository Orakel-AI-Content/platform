// Pipeline de exemplo (workspace#186): quatro etapas de teste que provam a execução em etapas de
// ponta a ponta, sem as etapas reais do artigo (pesquisa, escrita, SEO, imagens, avaliação).
// `brief` só lê o pedido; `published` lê o publicado do site no Backoffice e grava só as
// contagens (platform#1073); `intro` é paga, pela receita de exemplo; `assemble` junta os
// resultados de `brief` e `intro`.
import { exampleRecipe } from '../recipes/example.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { missingSections } from '../recipes/recipe.ts';
import { StageError, type Pipeline, type StageResult } from './pipeline.ts';

export const EXAMPLE_PIPELINE_ID = 'example';

function previousResult(previous: Readonly<Record<string, StageResult>>, id: string): StageResult {
  const result = previous[id];
  if (result === undefined) throw new StageError(`Sem o resultado da etapa ${id}`);
  return result;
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
  ],
};
