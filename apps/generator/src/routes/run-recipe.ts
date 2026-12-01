// Executar receita (workspace#184, R1 a R4): valida o pedido pelo contrato, resolve a receita,
// barra seção exigida ausente antes de chamar o LLM e pede a saída no formato da receita (saída
// estruturada do generateText). Devolve a saída com a receita e a versão que a produziram, o
// modelo, o uso e o id da execução. O modelo é o da receita (LLM_RECIPE_MODELS), ou o padrão
// (LLM_MODEL) quando o mapa não a cita.
//
// Dois modos na mesma rota. Geração: a saída da receita, com resumo vazio. Ajuste por
// comentário: recebe a proposta aberta, o comentário e o resumo dos ajustes anteriores, e pede
// ao LLM, numa chamada só, a nova proposta e o resumo atualizado ({ output, summary }). O resumo
// não é gravado à parte: vai e volta pelo contrato, e fica só nas entradas da execução.
//
// Registro (workspace#185, platform#1035): depois de validar o pedido e antes de chamar o LLM, a
// rota abre a execução (executions.ts); se não conseguir, responde internal sem chamar o LLM.
// Fecha em todo caminho: sucesso, falha conhecida (com o motivo e o uso que o provedor informou)
// e erro desconhecido. Falha ao fechar só vai para o log: a saída já paga ainda é devolvida, e a
// linha fica `running` para a recuperação da workspace#186. Custo pela tabela de preços, com o
// id configurado do modelo (a chave da tabela); a linha guarda o modelo que respondeu.
//
// Uma tentativa só (maxRetries: 0) e prazo abaixo do cliente do Backoffice (90 s), para o
// motor responder provider_unavailable antes de o cliente desistir. A mensagem do provedor e a
// saída inválida do modelo nunca são repassadas, logadas nem gravadas.
import {
  RunInputsSchema,
  RunRecipeRequestSchema,
  RunRecipeResponseSchema,
  type ErrorCode,
  type ProfileSectionId,
  type RunRecipeResponse,
} from '@orakel/generator-contract';
import { APICallError, generateText, NoObjectGeneratedError, Output } from 'ai';
import type { Logger } from 'pino';
import type { z } from 'zod';
import type { ExecutionEnd, ExecutionLog, FailureReason, OpenExecution } from '../executions.ts';
import type { ModelSet, ResolvedModel } from '../llm/model.ts';
import { costUsd, type TokenUsage } from '../pricing.ts';
import { buildAdjustPrompt, buildRecipePrompt, type RecipePrompt } from '../recipes/prompt.ts';
import { adjustOutputSchema, missingSections, outputName } from '../recipes/recipe.ts';
import { getRecipe } from '../recipes/registry.ts';

export const RUN_RECIPE_PATH = '/v1/run-recipe';

/** Prazo da chamada ao provedor; abaixo dos 90 s do GENERATOR_RUN_TIMEOUT_MS do Backoffice. */
export const RUN_PROVIDER_TIMEOUT_MS = 80_000;

/**
 * Teto do corpo: seis seções de até 20 000 caracteres, a instrução extra e, no ajuste, a
 * proposta aberta, em UTF-8 (até 4 bytes por caractere).
 */
export const RUN_MAX_BODY_BYTES = 512 * 1024;

/** Teto de saída da geração; por receita só quando uma receita precisar. */
export const RUN_MAX_OUTPUT_TOKENS = 4000;

export type RunRecipeOptions = {
  timeoutMs?: number;
  logger?: Logger;
  /** Relógio do início e do fim da execução; os testes o fixam. */
  now?: () => Date;
};

export type RunRecipeFailure =
  | { ok: false; code: ErrorCode; message: string }
  | {
      ok: false;
      code: 'missing_profile_sections';
      message: string;
      missingSections: ProfileSectionId[];
    };

export type RunRecipeResult = { ok: true; value: RunRecipeResponse } | RunRecipeFailure;

type Generated<Output> = {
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

type GenerateCall<Output> = RecipePrompt & {
  schema: z.ZodType<Output>;
  name: string;
  ref: RunRecipeResponse['recipe'];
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

type Logged = { log: ExecutionLog; now: () => Date; timeoutMs: number; logger: Logger | undefined };

/**
 * Abre a execução, chama o LLM e fecha a execução com o desfecho. Sem registro aberto não há
 * chamada: a falha ao abrir vira internal.
 */
async function generateLogged<Output>(
  { log, now, timeoutMs, logger }: Logged,
  model: ResolvedModel,
  opening: Omit<OpenExecution, 'prompt' | 'model' | 'startedAt'>,
  call: GenerateCall<Output>,
): Promise<{ ok: true; runId: string; generated: Generated<Output> } | RunRecipeFailure> {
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

export async function runRecipe(
  models: ModelSet,
  log: ExecutionLog,
  body: unknown,
  { timeoutMs = RUN_PROVIDER_TIMEOUT_MS, logger, now = () => new Date() }: RunRecipeOptions = {},
): Promise<RunRecipeResult> {
  const request = RunRecipeRequestSchema.safeParse(body);
  if (!request.success) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'Corpo fora do contrato de executar receita',
    };
  }
  const data = request.data;

  const found = getRecipe(data.recipeId);
  if (!found.ok) {
    return { ok: false, code: 'bad_request', message: `Receita desconhecida: ${found.recipeId}` };
  }
  const { recipe } = found;
  const model = models.forRecipe(recipe.id);

  // O contrato aceita a proposta como `unknown`; quem sabe o formato dela é a receita.
  if (data.mode === 'adjust' && !recipe.outputSchema.safeParse(data.currentOutput).success) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'A proposta atual está fora do formato da receita',
    };
  }

  const missing = missingSections(recipe, data.profile);
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'missing_profile_sections',
      message: 'O perfil não tem as seções exigidas pela receita',
      missingSections: missing,
    };
  }

  const ref = { id: recipe.id, version: recipe.version };
  const logged: Logged = { log, now, timeoutMs, logger };
  // Entradas como vieram, sem a receita e a origem, que têm coluna própria.
  const opening = { source: data.source, recipe: ref, inputs: RunInputsSchema.parse(data) };
  let produced: {
    runId: string;
    output: unknown;
    summary: string;
    modelId: string;
    usage: TokenUsage;
  };
  if (data.mode === 'adjust') {
    const result = await generateLogged(logged, model, opening, {
      ...buildAdjustPrompt(recipe, data),
      schema: adjustOutputSchema(recipe),
      name: outputName(recipe.id, 'adjust'),
      ref,
    });
    if (!result.ok) return result;
    const { generated } = result;
    const { output, summary } = generated.output;
    produced = {
      runId: result.runId,
      output,
      summary,
      modelId: generated.modelId,
      usage: generated.usage,
    };
  } else {
    const result = await generateLogged(logged, model, opening, {
      ...buildRecipePrompt(recipe, data.profile, data.extraInstructions),
      schema: recipe.outputSchema,
      name: outputName(recipe.id, 'generate'),
      ref,
    });
    if (!result.ok) return result;
    const { generated } = result;
    produced = {
      runId: result.runId,
      output: generated.output,
      summary: '',
      modelId: generated.modelId,
      usage: generated.usage,
    };
  }

  return {
    ok: true,
    value: RunRecipeResponseSchema.parse({
      output: produced.output,
      recipe: ref,
      model: produced.modelId,
      usage: produced.usage,
      summary: produced.summary,
      runId: produced.runId,
    }),
  };
}
