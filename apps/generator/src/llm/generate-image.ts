// Chamada registrada de imagem (platform#1195), no molde do generateLogged das receitas
// (recipes/generate.ts): abre a execução (executions.ts) antes de chamar o provedor e não chama
// se não abrir; fecha em todo caminho — sucesso, falha conhecida (com o motivo) e erro
// desconhecido. Falha ao fechar só vai para o log: a imagem já paga ainda é devolvida, e a linha
// fica `running` para a recuperação. Uma tentativa só, com prazo; a mensagem do provedor nunca é
// repassada, logada nem gravada.
//
// A linha da execução é a mesma das receitas, sem migração: a imagem não é uma receita, então
// grava a referência fixa IMAGE_EXECUTION_REF, as entradas que quem chama informa (na etapa, as
// mesmas das receitas dela), o pedido de imagem como prompt e nenhum token. O custo é o que o
// provedor informa na resposta (o `usage.cost` do OpenRouter; workspace#203); sem ele, o preço por
// imagem do modelo configurado (pricing.ts) vezes as imagens devolvidas; desconhecido (`null`)
// quando o modelo está fora da tabela ou a chamada falha, porque não se sabe se o provedor cobrou.
//
// Com o provedor do modelo em vigor sem chave (`ImageProviderKeyMissingError`, do
// `imageModelOrMissingKey`; platform#1275), a execução é aberta com o modelo configurado e fechada
// como falha (`provider_key_missing`), sem custo, e o provedor não é chamado. O erro nomeia o
// provedor.
import type { ErrorCode, RecipeRef } from '@orakel/generator-contract';
import { APICallError } from 'ai';
import type { Logger } from 'pino';
import type { ExecutionEnd, ExecutionLog, FailureReason, OpenExecution } from '../executions.ts';
import { IMAGE_PRICE_USD, imageCostUsd, type ImagePricingTable } from '../pricing.ts';
import {
  ImageProviderError,
  ImageProviderKeyMissingError,
  type GeneratedImage,
  type ImageOptions,
  type ResolvedImageModel,
} from './image.ts';

/** Referência gravada no lugar da receita em toda execução de imagem. */
export const IMAGE_EXECUTION_REF = { id: 'image', version: 1 } as const satisfies RecipeRef;

export type ImageLogged = {
  log: ExecutionLog;
  now: () => Date;
  timeoutMs: number;
  logger: Logger | undefined;
  /** Só para os testes; em produção, a tabela de pricing.ts. */
  prices?: ImagePricingTable;
};

/** O que a execução de imagem recebe de quem chama: a origem, as entradas e a etapa. */
export type ImageOpening = Omit<OpenExecution, 'recipe' | 'prompt' | 'model' | 'startedAt'>;

export type GeneratedImageLogged = {
  ok: true;
  runId: string;
  image: GeneratedImage;
  /** O modelo que respondeu. */
  modelId: string;
};

/** Falha da chamada registrada, já como erro do contrato. */
export type GenerateImageFailure = { ok: false; code: ErrorCode; message: string };

type KnownFailure = { code: ErrorCode; message: string; reason: FailureReason };

class ImageTimeoutError extends Error {
  override name = 'ImageTimeoutError';
}

/** A chamada ao provedor, presa ao prazo mesmo que o provedor ignore o sinal. */
async function callWithin(
  model: ResolvedImageModel,
  prompt: string,
  options: ImageOptions,
  timeoutMs: number,
): ReturnType<ResolvedImageModel['generate']> {
  const signal = AbortSignal.timeout(timeoutMs);
  let onAbort: (() => void) | undefined;
  const expired = new Promise<never>((_, reject) => {
    onAbort = () => reject(new ImageTimeoutError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const request = {
      prompt,
      abortSignal: signal,
      ...(options.aspectRatio === undefined ? {} : { aspectRatio: options.aspectRatio }),
    };
    return await Promise.race([model.generate(request), expired]);
  } catch (error) {
    throw signal.aborted ? new ImageTimeoutError() : error;
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
  }
}

/** A falha conhecida do provedor, ou `undefined` para o erro desconhecido. */
function knownFailure(
  error: unknown,
  model: ResolvedImageModel,
  timeoutMs: number,
  logger: Logger | undefined,
): KnownFailure | undefined {
  if (error instanceof ImageTimeoutError) {
    logger?.warn({ model: model.id, timeoutMs }, 'provedor de imagem sem resposta no prazo');
    return {
      code: 'provider_unavailable',
      message: `O provedor de imagem não respondeu em ${String(timeoutMs / 1000)} s`,
      reason: 'provider_timeout',
    };
  }
  const statusCode =
    error instanceof ImageProviderError
      ? error.statusCode
      : APICallError.isInstance(error)
        ? error.statusCode
        : null;
  if (statusCode === null) return undefined;
  logger?.warn({ model: model.id, statusCode }, 'provedor de imagem recusou a chamada');
  return {
    code: 'provider_unavailable',
    message: `O provedor de imagem recusou a chamada (${statusCode === undefined ? 'sem status' : String(statusCode)})`,
    reason: 'provider_error',
  };
}

/**
 * Abre a execução, pede a imagem ao provedor e fecha a execução com o desfecho. Sem registro
 * aberto não há chamada: a falha ao abrir vira internal. Devolve a primeira imagem gerada. A
 * proporção das opções (platform#1218) vai ao provedor e não muda o registro nem o custo.
 */
export async function generateImageLogged(
  { log, now, timeoutMs, logger, prices = IMAGE_PRICE_USD }: ImageLogged,
  model: ResolvedImageModel | ImageProviderKeyMissingError,
  opening: ImageOpening,
  prompt: string,
  options: ImageOptions = {},
): Promise<GeneratedImageLogged | GenerateImageFailure> {
  let runId: string;
  try {
    runId = await log.open({
      ...opening,
      recipe: IMAGE_EXECUTION_REF,
      prompt: { system: '', prompt },
      model: model instanceof ImageProviderKeyMissingError ? model.modelId : model.id,
      startedAt: now(),
    });
  } catch (error) {
    const modelId = model instanceof ImageProviderKeyMissingError ? model.modelId : model.id;
    logger?.error({ err: error, model: modelId }, 'falha ao abrir o registro da execução');
    return { ok: false, code: 'internal', message: 'Não foi possível registrar a execução' };
  }

  const close = async (execution: ExecutionEnd): Promise<void> => {
    try {
      await log.close(runId, { ...execution, finishedAt: now() });
    } catch (error) {
      logger?.error({ err: error, runId }, 'falha ao fechar o registro da execução');
    }
  };
  if (model instanceof ImageProviderKeyMissingError) {
    logger?.error(
      { provider: model.provider, model: model.modelId },
      'provedor de imagem em vigor sem chave no motor',
    );
    await close({
      outcome: 'failed',
      reason: 'provider_key_missing',
      model: model.modelId,
      usage: null,
      costUsd: null,
    });
    return { ok: false, code: 'provider_unavailable', message: model.message };
  }
  const failed = (reason: FailureReason): ExecutionEnd => ({
    outcome: 'failed',
    reason,
    model: model.id,
    usage: null,
    costUsd: null,
  });

  let response;
  try {
    response = await callWithin(model, prompt, options, timeoutMs);
  } catch (error) {
    const known = knownFailure(error, model, timeoutMs, logger);
    if (known === undefined) {
      await close(failed('internal'));
      throw error;
    }
    await close(failed(known.reason));
    return { ok: false, code: known.code, message: known.message };
  }

  const [image] = response.images;
  if (image === undefined) {
    logger?.warn({ model: model.id }, 'provedor de imagem não devolveu imagem');
    await close(failed('invalid_output'));
    return {
      ok: false,
      code: 'provider_unavailable',
      message: 'O provedor de imagem não devolveu imagem',
    };
  }
  await close({
    outcome: 'succeeded',
    model: response.modelId,
    usage: null,
    costUsd: response.costUsd ?? imageCostUsd(model.id, response.images.length, prices),
  });
  return { ok: true, runId, image, modelId: response.modelId };
}
