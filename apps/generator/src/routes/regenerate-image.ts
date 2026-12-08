// Outra imagem por comentário (workspace#173, R5; platform#1203): na revisão, a pessoa pede uma
// imagem nova no lugar de uma do artigo, a capa ou uma do corpo. A rota valida o pedido pelo
// contrato, barra seção exigida ausente antes de qualquer chamada paga e faz duas chamadas, as
// duas registradas e ligadas ao site e ao conteúdo do pedido:
//
//   1. a receita do plano de imagens (`article-image-plan`, a mesma versão e as mesmas instruções
//      da etapa), com o schema estreitado a zero imagens do corpo e o pedido de outra imagem
//      (recipes/article-image-plan.ts): devolve em `cover` a descrição e o texto alternativo;
//   2. a imagem, pelo generateImageLogged, com a descrição da receita e a proporção padrão do
//      modelo, no modelo de imagem em vigor, lido logo antes (platform#1275): a escolha salva
//      vale no pedido seguinte. Sem saber qual é, responde internal sem abrir a execução; com o
//      provedor dele sem chave, a execução fica registrada como falha.
//
// A imagem gerada é gravada no armazenamento e registrada no Backoffice (backoffice/
// media-uploads.ts), e a rota responde a chave do envio com o texto alternativo novo, sem esperar
// a ingestão: quem acompanha o envio é o Backoffice. Se a receita ou a imagem falham, nada é
// gravado nem registrado.
//
// Uma tentativa por chamada (maxRetries: 0). Os três prazos somados ficam abaixo do prazo do
// cliente do Backoffice (130 s), para o motor responder antes de o cliente desistir. A mensagem do
// provedor, o token e a credencial do armazenamento nunca vão para a resposta, o log nem o banco.
import {
  RegenerateImageRequestSchema,
  RegenerateImageResponseSchema,
  type ProfileSectionId,
  type RegenerateImageResponse,
  type RunInputs,
} from '@orakel/generator-contract';
import type { Logger } from 'pino';
import type { UploadImage } from '../backoffice/media-uploads.ts';
import type { ExecutionLog } from '../executions.ts';
import { generateImageLogged } from '../llm/generate-image.ts';
import {
  IMAGE_MODEL_UNAVAILABLE_MESSAGE,
  imageModelOrMissingKey,
  type ImageModelSource,
  type ImageProviderKeyMissingError,
  type ResolvedImageModel,
} from '../llm/image.ts';
import {
  MODEL_UNAVAILABLE_MESSAGE,
  modelOrMissingKey,
  type ModelSet,
  type ProviderKeyMissingError,
  type ResolvedModel,
} from '../llm/model.ts';
import { StageError } from '../pipelines/pipeline.ts';
import {
  anotherImageRequest,
  articleImagePlanRecipe,
  imagePlanSchema,
} from '../recipes/article-image-plan.ts';
import { generateLogged } from '../recipes/generate.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { missingSections, outputName } from '../recipes/recipe.ts';
import type { RunRecipeFailure } from './run-recipe.ts';

export const REGENERATE_IMAGE_PATH = '/v1/regenerate-image';

/** Prazo da receita que planeja a imagem. */
export const REGENERATE_RECIPE_TIMEOUT_MS = 40_000;
/** Prazo da chamada ao provedor de imagem. */
export const REGENERATE_IMAGE_TIMEOUT_MS = 60_000;
/** Prazo da gravação no armazenamento somada ao registro no Backoffice. */
export const REGENERATE_UPLOAD_TIMEOUT_MS = 20_000;

/** O que a rota usa do boot: os modelos, o registro de execuções e a gravação do envio. */
export type RegenerateImageDeps = {
  models: ModelSet;
  /** O modelo de imagem em vigor (llm/image.ts, `settingsImageModel`). */
  imageModels: ImageModelSource;
  log: ExecutionLog;
  /** Grava a imagem e registra o envio, sem esperar a ingestão. */
  uploadImage: UploadImage;
};

export type RegenerateImageOptions = {
  recipeTimeoutMs?: number;
  imageTimeoutMs?: number;
  uploadTimeoutMs?: number;
  logger?: Logger;
  /** Relógio do início e do fim das execuções; os testes o fixam. */
  now?: () => Date;
};

export type RegenerateImageResult = { ok: true; value: RegenerateImageResponse } | RunRecipeFailure;

class UploadTimeoutError extends Error {
  override name = 'UploadTimeoutError';
}

/** O envio preso ao prazo: o armazenamento não tem prazo próprio. */
async function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new UploadTimeoutError()), timeoutMs);
  });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
  }
}

export async function regenerateImage(
  { models, imageModels, log, uploadImage }: RegenerateImageDeps,
  body: unknown,
  {
    recipeTimeoutMs = REGENERATE_RECIPE_TIMEOUT_MS,
    imageTimeoutMs = REGENERATE_IMAGE_TIMEOUT_MS,
    uploadTimeoutMs = REGENERATE_UPLOAD_TIMEOUT_MS,
    logger,
    now = () => new Date(),
  }: RegenerateImageOptions = {},
): Promise<RegenerateImageResult> {
  const request = RegenerateImageRequestSchema.safeParse(body);
  if (!request.success) {
    return { ok: false, code: 'bad_request', message: 'Corpo fora do contrato de outra imagem' };
  }
  const { source, profile, title, currentAlt, comment } = request.data;

  const missing: ProfileSectionId[] = missingSections(articleImagePlanRecipe, profile);
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'missing_profile_sections',
      message: 'O perfil não tem as seções exigidas pela receita',
      missingSections: missing,
    };
  }

  // Só a capa: a imagem nova vem em `cover`, seja a capa ou uma imagem do corpo.
  const recipe = { ...articleImagePlanRecipe, outputSchema: imagePlanSchema(0) };
  const ref = { id: recipe.id, version: recipe.version };
  const asked = anotherImageRequest({ title, currentAlt, comment });
  // As entradas das duas execuções: o perfil e o pedido livre, como numa geração.
  const inputs: RunInputs = { mode: 'generate', profile, request: asked };

  // O modelo em vigor, lido agora (platform#1252) e antes de abrir a execução. Com o provedor
  // dele sem chave, o `generateLogged` registra a execução da receita como falha (platform#1256).
  let model: ResolvedModel | ProviderKeyMissingError;
  try {
    model = await modelOrMissingKey(models, recipe.id);
  } catch (error) {
    logger?.error({ err: error, recipe: recipe.id }, 'modelo em vigor indisponível');
    return { ok: false, code: 'internal', message: MODEL_UNAVAILABLE_MESSAGE };
  }

  const planned = await generateLogged(
    { log, now, timeoutMs: recipeTimeoutMs, logger },
    model,
    { source, recipe: ref, inputs },
    {
      ...buildRecipePrompt(recipe, profile, undefined, undefined, asked),
      schema: recipe.outputSchema,
      name: outputName(recipe.id, 'generate'),
      ref,
    },
  );
  if (!planned.ok) return planned;
  const { cover } = planned.generated.output;

  let imageModel: ResolvedImageModel | ImageProviderKeyMissingError;
  try {
    imageModel = await imageModelOrMissingKey(imageModels);
  } catch (error) {
    logger?.error({ err: error }, 'modelo de imagem em vigor indisponível');
    return { ok: false, code: 'internal', message: IMAGE_MODEL_UNAVAILABLE_MESSAGE };
  }
  const generated = await generateImageLogged(
    { log, now, timeoutMs: imageTimeoutMs, logger },
    imageModel,
    { source, inputs },
    cover.prompt,
  );
  if (!generated.ok) return generated;

  let uploadKey: string;
  try {
    ({ uploadKey } = await within(uploadImage(source.siteId, generated.image), uploadTimeoutMs));
  } catch (error) {
    if (!(error instanceof StageError) && !(error instanceof UploadTimeoutError)) throw error;
    // A mensagem da StageError já sai sem token nem credencial (backoffice/media-uploads.ts).
    logger?.warn(
      { siteId: source.siteId, contentId: source.contentId, reason: error.message || error.name },
      'envio da imagem gerada falhou',
    );
    return { ok: false, code: 'internal', message: 'Não foi possível guardar a imagem gerada' };
  }

  return { ok: true, value: RegenerateImageResponseSchema.parse({ uploadKey, alt: cover.alt }) };
}
