// Executar receita (workspace#184, R1 a R4): valida o pedido pelo contrato, resolve a receita,
// barra seção exigida ausente antes de chamar o LLM e pede a saída no formato da receita (saída
// estruturada do generateText). Devolve a saída com a receita e a versão que a produziram, o
// modelo e o uso. O modelo é o da receita (LLM_RECIPE_MODELS), ou o padrão (LLM_MODEL) quando
// o mapa não a cita.
//
// Dois modos na mesma rota. Geração: a saída da receita, com resumo vazio. Ajuste por
// comentário: recebe a proposta aberta, o comentário e o resumo dos ajustes anteriores, e pede
// ao LLM, numa chamada só, a nova proposta e o resumo atualizado ({ output, summary }). O resumo
// não é gravado: vai e volta pelo contrato, preso à proposta aberta na tela.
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
import type { z } from 'zod';
import type { ModelSet, ResolvedModel } from '../llm/model.ts';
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

type Generated<Output> = {
  ok: true;
  output: Output;
  modelId: string;
  usage: RunRecipeResponse['usage'];
};

type GenerateCall<Output> = RecipePrompt & {
  schema: z.ZodType<Output>;
  name: string;
  ref: RunRecipeResponse['recipe'];
};

/** Uma chamada ao LLM com saída estruturada; as falhas conhecidas viram erro do contrato. */
async function generate<Output>(
  model: ResolvedModel,
  { system, prompt, schema, name, ref }: GenerateCall<Output>,
  timeoutMs: number,
  logger: Logger | undefined,
): Promise<Generated<Output> | RunRecipeFailure> {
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

  return {
    ok: true,
    output: result.output,
    modelId:
      model.provider === 'fixture' ? 'fixture' : `${model.provider}:${result.response.modelId}`,
    usage: {
      inputTokens: result.usage.inputTokens ?? 0,
      outputTokens: result.usage.outputTokens ?? 0,
    },
  };
}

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
  let produced: {
    output: unknown;
    summary: string;
    modelId: string;
    usage: Generated<unknown>['usage'];
  };
  if (data.mode === 'adjust') {
    const generated = await generate(
      model,
      {
        ...buildAdjustPrompt(recipe, data),
        schema: adjustOutputSchema(recipe),
        name: outputName(recipe.id, 'adjust'),
        ref,
      },
      timeoutMs,
      logger,
    );
    if (!generated.ok) return generated;
    const { output, summary } = generated.output;
    produced = { output, summary, modelId: generated.modelId, usage: generated.usage };
  } else {
    const generated = await generate(
      model,
      {
        ...buildRecipePrompt(recipe, data.profile, data.extraInstructions),
        schema: recipe.outputSchema,
        name: outputName(recipe.id, 'generate'),
        ref,
      },
      timeoutMs,
      logger,
    );
    if (!generated.ok) return generated;
    produced = {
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
    }),
  };
}
