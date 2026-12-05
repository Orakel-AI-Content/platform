// Pipeline do artigo (workspace#171): a produção real de um artigo, etapa por etapa. Nasce com a
// pesquisa (platform#1172); escrita, SEO e entrega chegam nas Tasks seguintes, e só então ele vira
// o padrão do Backoffice (GENERATOR_ARTICLE_PIPELINE). Enquanto isso, fica registrado e não é
// pedido por ninguém.
//
// `research`: a receita de pesquisa, pela leitura externa (`callRecipeWithWeb`), com a pauta no
// bloco do pedido e os anexos no material de consulta, nunca no `system`. Grava o roteiro e as
// fontes, que são exatamente as páginas que as ferramentas consultaram na chamada, nunca as que o
// modelo cita. Sem nenhuma página, o roteiro não tem em que se apoiar: a etapa falha e tenta de
// novo.
import { articleResearchRecipe } from '../recipes/article-research.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { missingSections } from '../recipes/recipe.ts';
import { StageError, type Pipeline, type Stage } from './pipeline.ts';

export const ARTICLE_PIPELINE_ID = 'article';
export const RESEARCH_STAGE_ID = 'research';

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

export const articlePipeline: Pipeline = {
  id: ARTICLE_PIPELINE_ID,
  stages: [researchStage],
};
