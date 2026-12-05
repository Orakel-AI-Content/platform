// Pipeline de correção (workspace#172, R4; platform#1188): a correção pedida na devolução deixa de
// ser uma rotina do Backoffice e vira uma produção do motor. Nasce com a etapa `correct`; a
// avaliação e a entrega da versão seguinte chegam na Task seguinte (platform#1189).
//
// `correct`: confere a versão devolvida pelo modelo de conteúdo e chama a receita de correção pela
// chamada sem web (`callRecipe`), com o comentário, o artigo atual (só os blocos dos tipos do
// pedido que o motor escreve, numerados) e os tipos no bloco do pedido. Sem nenhum tipo escrito
// (ou sem a lista), a etapa falha antes da chamada paga. Grava o artigo corrigido inteiro, no
// formato da versão (o conteúdo sem o id): os blocos não escritos voltam na posição em que
// estavam, e slug, autores, taxonomias e capa são os da versão. Número de bloco que não é de
// bloco escrito da versão faz a etapa falhar e tentar de novo.
import { CORRECTION_PIPELINE_ID } from '@orakel/generator-contract';
import {
  articleCorrectRecipe,
  articleCorrectSchema,
  correctRequest,
  mergeCorrection,
  parseVersion,
} from '../recipes/article-correct.ts';
import { writtenBlockTypes } from '../recipes/article-write.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { missingSections } from '../recipes/recipe.ts';
import { StageError, type Pipeline, type Stage } from './pipeline.ts';

export { CORRECTION_PIPELINE_ID };
export const CORRECT_STAGE_ID = 'correct';

export const correctStage: Stage = {
  id: CORRECT_STAGE_ID,
  run: async ({ request, callRecipe }) => {
    const { correction } = request;
    // O contrato já exige a correção neste pipeline; a etapa não roda sem ela.
    if (correction === undefined) throw new StageError('Pedido sem os dados da correção');
    const missing = missingSections(articleCorrectRecipe, request.profile);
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
    const parsed = parseVersion(correction.version);
    if (!parsed.ok) {
      throw new StageError(`Versão devolvida inválida: ${parsed.issues.join('; ')}`);
    }
    const { version } = parsed;

    const recipe = { ...articleCorrectRecipe, outputSchema: articleCorrectSchema(types) };
    const prompt = buildRecipePrompt(
      recipe,
      request.profile,
      request.extraInstructions,
      undefined,
      correctRequest({ comment: correction.comment, version, blockTypes: types }),
    );
    const output = await callRecipe(recipe, prompt);
    const merged = mergeCorrection(version, output, types);
    if (!merged.ok) {
      throw new StageError(`Correção inválida: ${merged.issues.join('; ')}`);
    }
    return merged.content;
  },
};

export const correctionPipeline: Pipeline = {
  id: CORRECTION_PIPELINE_ID,
  stages: [correctStage],
};
