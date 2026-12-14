// Pipeline de correção (workspace#172, R4; platform#1188): a correção pedida na devolução deixa de
// ser uma rotina do Backoffice e vira uma produção do motor, em três etapas: corrige, avalia de
// novo e entrega a versão seguinte (platform#1189).
//
// `correct`: confere a versão devolvida pelo modelo de conteúdo e chama a receita de correção pela
// chamada sem web (`callRecipe`), com o comentário, o artigo atual (só os blocos dos tipos do
// pedido que o motor escreve, numerados, com o texto rico em Markdown) e os tipos no bloco do
// pedido. A resposta volta do Markdown para os blocos do modelo de conteúdo antes da junção. Sem nenhum tipo escrito
// (ou sem a lista), a etapa falha antes da chamada paga. Grava o artigo corrigido inteiro, no
// formato da versão (o conteúdo sem o id): os blocos não escritos voltam na posição em que
// estavam, e slug, autores, taxonomias e capa são os da versão. Número de bloco que não é de
// bloco escrito da versão faz a etapa falhar e tentar de novo.
//
// `assess`: a mesma avaliação do pipeline `article` (`assessArticle`: mesma receita, mesma versão,
// uma chamada paga), sobre o artigo corrigido: o título, a descrição e os blocos dos tipos do
// pedido que o motor escreve. A correção não tem pesquisa: a avaliação vai sem fontes, só com os
// anexos do pedido. Grava a avaliação, no formato do contrato; a nota só informa.
//
// `deliver`: sem chamada paga, entrega o artigo corrigido da `correct` e a avaliação da `assess`
// pelo `deliverVersion` do contexto, que grava a versão seguinte do conteúdo "em revisão" sobre a
// versão-base do pedido. Se o editor já mexeu no artigo, o Backoffice recusa (409), a etapa falha
// com o motivo de versão-base desatualizada e o artigo continua devolvido. A rota não tem chave de
// entrega: a repetição depois de uma entrega já gravada também é recusada assim. Grava o
// `contentId`, que vira o da produção.
import { ArticleAssessmentSchema, CORRECTION_PIPELINE_ID } from '@orakel/generator-contract';
import { z } from 'zod';
import {
  articleCorrectRecipe,
  articleCorrectSchema,
  correctRequest,
  currentArticle,
  mergeCorrection,
  parseVersion,
  toCorrectedArticle,
} from '../recipes/article-correct.ts';
import { writtenBlockTypes } from '../recipes/article-write.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { missingSections } from '../recipes/recipe.ts';
import { assessArticle, WriteResultSchema } from './article.ts';
import { StageError, type Pipeline, type Stage } from './pipeline.ts';

export { CORRECTION_PIPELINE_ID };
export const CORRECT_STAGE_ID = 'correct';
export const ASSESS_STAGE_ID = 'assess';
export const DELIVER_STAGE_ID = 'deliver';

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
    const converted = toCorrectedArticle(output);
    if (!converted.ok) {
      throw new StageError(`Correção inválida: ${converted.issues.join('; ')}`);
    }
    const merged = mergeCorrection(version, converted.article, types);
    if (!merged.ok) {
      throw new StageError(`Correção inválida: ${merged.issues.join('; ')}`);
    }
    return merged.content;
  },
};

/** O artigo corrigido gravado pela `correct`, como a entrega o lê: a versão, com os blocos. */
const CorrectedResultSchema = z.looseObject({ blocks: z.array(z.looseObject({})).min(1) });

/** O resultado gravado pela etapa `assess`, como a entrega o lê. */
export const AssessResultSchema = z.object({ assessment: ArticleAssessmentSchema });

export const assessStage: Stage = {
  id: ASSESS_STAGE_ID,
  run: async (context) => {
    const { request, previous } = context;
    const corrected = previous[CORRECT_STAGE_ID];
    const parsed = corrected === undefined ? undefined : parseVersion(corrected);
    if (parsed?.ok !== true) throw new StageError('Resultado da correção ausente ou inválido');
    // Só o que o motor escreve é avaliado, como no artigo novo; os demais blocos (imagens) ficam.
    const { title, description, blocks } = currentArticle(
      parsed.version,
      writtenBlockTypes(request.blockTypes),
    );
    const written = WriteResultSchema.shape.blocks.safeParse(blocks);
    if (!written.success) {
      throw new StageError('Artigo corrigido sem bloco escrito pelo motor');
    }
    // A descrição é opcional na versão; a correção não tem pesquisa, então não há fontes.
    const assessment = await assessArticle(
      context,
      { title, description: description ?? '', blocks: written.data },
      [],
    );
    return { assessment };
  },
};

export const deliverStage: Stage = {
  id: DELIVER_STAGE_ID,
  run: async ({ previous, deliverVersion }) => {
    const corrected = CorrectedResultSchema.safeParse(previous[CORRECT_STAGE_ID]);
    if (!corrected.success) throw new StageError('Resultado da correção ausente ou inválido');
    const assessed = AssessResultSchema.safeParse(previous[ASSESS_STAGE_ID]);
    if (!assessed.success) throw new StageError('Resultado da avaliação ausente ou inválido');
    const { id } = await deliverVersion({
      content: corrected.data,
      assessment: assessed.data.assessment,
    });
    return { contentId: id };
  },
};

export const correctionPipeline: Pipeline = {
  id: CORRECTION_PIPELINE_ID,
  stages: [correctStage, assessStage, deliverStage],
};
