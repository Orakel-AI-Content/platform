// Pipeline do artigo (workspace#171): a produção real de um artigo, etapa por etapa. Nasce com a
// pesquisa (platform#1172) e a escrita (platform#1173); SEO e entrega chegam nas Tasks seguintes,
// e só então ele vira o padrão do Backoffice (GENERATOR_ARTICLE_PIPELINE). Enquanto isso, fica
// registrado e não é pedido por ninguém.
//
// `research`: a receita de pesquisa, pela leitura externa (`callRecipeWithWeb`), com a pauta no
// bloco do pedido e os anexos no material de consulta, nunca no `system`. Grava o roteiro e as
// fontes, que são exatamente as páginas que as ferramentas consultaram na chamada, nunca as que o
// modelo cita. Sem nenhuma página, o roteiro não tem em que se apoiar: a etapa falha e tenta de
// novo.
//
// `write`: a receita de escrita, pela chamada sem web (`callRecipe`), com o roteiro, as fontes e os
// tipos de bloco no bloco do pedido e os anexos no material de consulta. O corpo só tem os tipos
// do pedido que o motor escreve: sem nenhum (ou sem a lista), a etapa falha antes da chamada paga.
// Link do corpo fora das fontes da pesquisa faz a etapa falhar e tentar de novo. Grava o título, a
// descrição e os blocos, numerados a partir de 1.
import { ResearchRecipeOutputSchema } from '@orakel/generator-contract';
import { z } from 'zod';
import { articleResearchRecipe } from '../recipes/article-research.ts';
import {
  articleWriteRecipe,
  articleWriteSchema,
  linksOutsideSources,
  writeRequest,
  writtenBlockTypes,
} from '../recipes/article-write.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { missingSections } from '../recipes/recipe.ts';
import { StageError, type Pipeline, type Stage } from './pipeline.ts';

export const ARTICLE_PIPELINE_ID = 'article';
export const RESEARCH_STAGE_ID = 'research';
export const WRITE_STAGE_ID = 'write';

/** O resultado gravado pela etapa `research`, como a `write` o lê. */
export const ResearchResultSchema = z.object({
  outline: ResearchRecipeOutputSchema,
  sources: z.array(z.object({ url: z.string(), title: z.string() })).min(1),
});

export const researchStage: Stage = {
  id: RESEARCH_STAGE_ID,
  run: async ({ request, callRecipeWithWeb }) => {
    const missing = missingSections(articleResearchRecipe, request.profile);
    if (missing.length > 0) {
      throw new StageError(`Perfil sem as seções exigidas: ${missing.join(', ')}`);
    }
    const prompt = buildRecipePrompt(
      articleResearchRecipe,
      request.profile,
      request.extraInstructions,
      request.attachments,
      request.brief,
    );
    const { output, pages } = await callRecipeWithWeb(articleResearchRecipe, prompt);
    if (pages.length === 0) throw new StageError('Pesquisa sem nenhuma página consultada');
    return {
      outline: output,
      sources: pages.map(({ url, title }) => ({ url, title })),
    };
  },
};

export const writeStage: Stage = {
  id: WRITE_STAGE_ID,
  run: async ({ request, previous, callRecipe }) => {
    const missing = missingSections(articleWriteRecipe, request.profile);
    if (missing.length > 0) {
      throw new StageError(`Perfil sem as seções exigidas: ${missing.join(', ')}`);
    }
    if (request.blockTypes === undefined) {
      throw new StageError('Pedido sem os tipos de bloco do site');
    }
    const [first, ...rest] = writtenBlockTypes(request.blockTypes);
    if (first === undefined) {
      throw new StageError(
        `Nenhum tipo de bloco do site é escrito pelo motor: ${request.blockTypes.join(', ')}`,
      );
    }
    const types = [first, ...rest] as const;
    const research = ResearchResultSchema.safeParse(previous[RESEARCH_STAGE_ID]);
    if (!research.success) throw new StageError('Resultado da pesquisa ausente ou inválido');
    const { outline, sources } = research.data;

    const recipe = { ...articleWriteRecipe, outputSchema: articleWriteSchema(types) };
    const prompt = buildRecipePrompt(
      recipe,
      request.profile,
      request.extraInstructions,
      request.attachments,
      writeRequest({ brief: request.brief, outline, sources, blockTypes: types }),
    );
    const { title, description, blocks } = await callRecipe(recipe, prompt);
    const outside = linksOutsideSources(blocks, sources);
    if (outside.length > 0) {
      throw new StageError(`Link fora das fontes da pesquisa: ${outside.join(', ')}`);
    }
    return {
      title,
      description,
      blocks: blocks.map((block, index) => ({ n: index + 1, ...block })),
    };
  },
};

export const articlePipeline: Pipeline = {
  id: ARTICLE_PIPELINE_ID,
  stages: [researchStage, writeStage],
};
