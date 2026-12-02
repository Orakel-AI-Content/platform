// Chamada registrada ao LLM com saída estruturada, a mesma para a rota de executar receita e para
// as etapas pagas de uma produção (platform#1067). Abre a execução (executions.ts) antes de
// chamar o LLM e não chama se não abrir; fecha em todo caminho: sucesso, falha conhecida (com o
// motivo e o uso que o provedor informou) e erro desconhecido. Falha ao fechar só vai para o
// log: a saída já paga ainda é devolvida, e a linha fica `running` para a recuperação.
// Custo pela tabela de preços, com o id configurado do modelo; a linha guarda o modelo que
// respondeu. Uma tentativa só (maxRetries: 0); a mensagem do provedor e a saída inválida do
// modelo nunca são repassadas, logadas nem gravadas.
import type { ErrorCode, RecipeRef } from '@orakel/generator-contract';
import { APICallError, generateText, NoObjectGeneratedError, Output } from 'ai';
import type { Logger } from 'pino';
import type { z } from 'zod';
import type { ExecutionEnd, ExecutionLog, FailureReason, OpenExecution } from '../executions.ts';
import type { ResolvedModel } from '../llm/model.ts';
import { costUsd, type TokenUsage } from '../pricing.ts';
import type { RecipePrompt } from './prompt.ts';

/** Teto de saída da geração; por receita só quando uma receita precisar. */
export const RUN_MAX_OUTPUT_TOKENS = 4000;

export type Generated<Output> = {
  ok: true;
  output: Output;
  modelId: string;
  usage: TokenUsage;
};

/** Falha conhecida da chamada: o erro do contrato, o motivo gravado e o uso informado. */
type GenerateFailure = {
  ok: false;
  code: ErrorCode;
  message: string;
  reason: FailureReason;
  usage: TokenUsage | null;
};

export type GenerateCall<Output> = RecipePrompt & {
  schema: z.ZodType<Output>;
  name: string;
  ref: RecipeRef;
};

/** Uso informado pelo AI SDK; sem ele, desconhecido (null), nunca zero. */
function toUsage(
  usage: { inputTokens: number | undefined; outputTokens: number | undefined } | undefined,
): TokenUsage | null {
  if (usage === undefined) return null;
  return { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 };
}

/** Uma chamada ao LLM com saída estruturada; as falhas conhecidas viram erro do contrato. */
async function generate<Output>(
  model: ResolvedModel,
  { system, prompt, schema, name, ref }: GenerateCall<Output>,
  timeoutMs: number,
  logger: Logger | undefined,
): Promise<Generated<Output> | GenerateFailure> {
  const signal = AbortSignal.timeout(timeoutMs);
  let result;
  try {
    result = await generateText({
      model: model.languageModel,
      system,
      prompt,
      // O nome leva o id da receita e o modo: guia o provedor e diz ao fixture o que devolver.
      output: Output.object({ schema, name }),
      maxRetries: 0,
      maxOutputTokens: RUN_MAX_OUTPUT_TOKENS,
      abortSignal: signal,
    });
  } catch (error) {
    if (signal.aborted) {
      logger?.warn({ model: model.id, recipe: ref, timeoutMs }, 'provedor sem resposta no prazo');
      return {
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor não respondeu em ${String(timeoutMs / 1000)} s`,
        reason: 'provider_timeout',
        usage: null,
      };
    }
    if (APICallError.isInstance(error)) {
      logger?.warn(
        { model: model.id, recipe: ref, statusCode: error.statusCode },
        'provedor recusou a chamada',
      );
      const status = error.statusCode === undefined ? 'sem status' : String(error.statusCode);
      return {
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor recusou a chamada (${status})`,
        reason: 'provider_error',
        usage: null,
      };
    }
    if (NoObjectGeneratedError.isInstance(error)) {
      logger?.warn({ model: model.id, recipe: ref }, 'modelo devolveu saída fora do formato');
      return {
        ok: false,
        code: 'provider_unavailable',
        message: 'O modelo devolveu uma saída fora do formato da receita',
        reason: 'invalid_output',
        // O modelo respondeu: os tokens foram cobrados mesmo com a saída inválida.
        usage: toUsage(error.usage),
      };
    }
    throw error;
  }

  return {
    ok: true,
    output: result.output,
    modelId:
      model.provider === 'fixture' ? 'fixture' : `${model.provider}:${result.response.modelId}`,
    usage: toUsage(result.usage) ?? { inputTokens: 0, outputTokens: 0 },
  };
}

export type Logged = {
  log: ExecutionLog;
  now: () => Date;
  timeoutMs: number;
  logger: Logger | undefined;
};

/** Falha da chamada registrada, já como erro do contrato. */
export type GenerateLoggedFailure = { ok: false; code: ErrorCode; message: string };

/**
 * Abre a execução, chama o LLM e fecha a execução com o desfecho. Sem registro aberto não há
 * chamada: a falha ao abrir vira internal.
 */
export async function generateLogged<Output>(
  { log, now, timeoutMs, logger }: Logged,
  model: ResolvedModel,
  opening: Omit<OpenExecution, 'prompt' | 'model' | 'startedAt'>,
  call: GenerateCall<Output>,
): Promise<{ ok: true; runId: string; generated: Generated<Output> } | GenerateLoggedFailure> {
  let runId: string;
  try {
    runId = await log.open({
      ...opening,
      prompt: { system: call.system, prompt: call.prompt },
      model: model.id,
      startedAt: now(),
    });
  } catch (error) {
    logger?.error({ err: error, recipe: call.ref }, 'falha ao abrir o registro da execução');
    return { ok: false, code: 'internal', message: 'Não foi possível registrar a execução' };
  }

  const close = async (execution: ExecutionEnd): Promise<void> => {
    try {
      await log.close(runId, { ...execution, finishedAt: now() });
    } catch (error) {
      logger?.error({ err: error, runId }, 'falha ao fechar o registro da execução');
    }
  };
  const cost = (usage: TokenUsage | null) => (usage === null ? null : costUsd(model.id, usage));

  let generated;
  try {
    generated = await generate(model, call, timeoutMs, logger);
  } catch (error) {
    await close({
      outcome: 'failed',
      reason: 'internal',
      model: model.id,
      usage: null,
      costUsd: null,
    });
    throw error;
  }
  if (!generated.ok) {
    await close({
      outcome: 'failed',
      reason: generated.reason,
      model: model.id,
      usage: generated.usage,
      costUsd: cost(generated.usage),
    });
    return { ok: false, code: generated.code, message: generated.message };
  }
  await close({
    outcome: 'succeeded',
    model: generated.modelId,
    usage: generated.usage,
    costUsd: cost(generated.usage),
  });
  return { ok: true, runId, generated };
}
