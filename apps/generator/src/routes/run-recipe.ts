// Executar receita, modo geração (workspace#184, R1 a R3): valida o pedido pelo contrato,
// resolve a receita, barra seção exigida ausente antes de chamar o LLM e pede a saída no
// formato da receita (saída estruturada do generateText). Devolve a saída com a receita e a
// versão que a produziram, o modelo e o uso. O ajuste por comentário entra na #1024. O modelo é
// o da receita (LLM_RECIPE_MODELS), ou o padrão (LLM_MODEL) quando o mapa não a cita.
//
// Uma tentativa só (maxRetries: 0) e prazo abaixo do cliente do Backoffice (90 s), para o
// motor responder provider_unavailable antes de o cliente desistir. A mensagem do provedor e a
// saída inválida do modelo nunca são repassadas nem logadas. Nada é gravado aqui: a #1035
// registra a execução a partir deste resultado.
import {
  RunRecipeRequestSchema,
  RunRecipeResponseSchema,
  type ErrorCode,
  type ProfileSectionId,
  type RunRecipeResponse,
} from '@orakel/generator-contract';
import { APICallError, generateText, NoObjectGeneratedError, Output } from 'ai';
import type { Logger } from 'pino';
import type { ModelSet } from '../llm/model.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { missingSections } from '../recipes/recipe.ts';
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

export type RunRecipeOptions = { timeoutMs?: number; logger?: Logger };

export type RunRecipeFailure =
  | { ok: false; code: ErrorCode; message: string }
  | {
      ok: false;
      code: 'missing_profile_sections';
      message: string;
      missingSections: ProfileSectionId[];
    };

export type RunRecipeResult = { ok: true; value: RunRecipeResponse } | RunRecipeFailure;

export async function runRecipe(
  models: ModelSet,
  body: unknown,
  { timeoutMs = RUN_PROVIDER_TIMEOUT_MS, logger }: RunRecipeOptions = {},
): Promise<RunRecipeResult> {
  const request = RunRecipeRequestSchema.safeParse(body);
  if (!request.success) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'Corpo fora do contrato de executar receita',
    };
  }
  if (request.data.mode !== 'generate') {
    return { ok: false, code: 'bad_request', message: 'O modo ajuste ainda não é suportado' };
  }

  const found = getRecipe(request.data.recipeId);
  if (!found.ok) {
    return { ok: false, code: 'bad_request', message: `Receita desconhecida: ${found.recipeId}` };
  }
  const { recipe } = found;
  const model = models.forRecipe(recipe.id);

  const missing = missingSections(recipe, request.data.profile);
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'missing_profile_sections',
      message: 'O perfil não tem as seções exigidas pela receita',
      missingSections: missing,
    };
  }

  const { system, prompt } = buildRecipePrompt(
    recipe,
    request.data.profile,
    request.data.extraInstructions,
  );
  const ref = { id: recipe.id, version: recipe.version };
  const signal = AbortSignal.timeout(timeoutMs);
  let result;
  try {
    result = await generateText({
      model: model.languageModel,
      system,
      prompt,
      // O nome leva o id da receita: guia o provedor e diz ao fixture qual saída devolver.
      output: Output.object({ schema: recipe.outputSchema, name: recipe.id }),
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
      };
    }
    if (NoObjectGeneratedError.isInstance(error)) {
      logger?.warn({ model: model.id, recipe: ref }, 'modelo devolveu saída fora do formato');
      return {
        ok: false,
        code: 'provider_unavailable',
        message: 'O modelo devolveu uma saída fora do formato da receita',
      };
    }
    throw error;
  }

  const responded =
    model.provider === 'fixture' ? 'fixture' : `${model.provider}:${result.response.modelId}`;
  return {
    ok: true,
    value: RunRecipeResponseSchema.parse({
      output: result.output,
      recipe: ref,
      model: responded,
      usage: {
        inputTokens: result.usage.inputTokens ?? 0,
        outputTokens: result.usage.outputTokens ?? 0,
      },
      summary: '',
    }),
  };
}
