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
// Registro (workspace#185, platform#1035): depois de validar o pedido, a rota chama o LLM pelo
// generateLogged (recipes/generate.ts), que abre a execução antes e a fecha em todo caminho; se
// não conseguir abrir, a rota responde internal sem chamar o LLM.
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
import type { Logger } from 'pino';
import type { ExecutionLog } from '../executions.ts';
import type { ModelSet } from '../llm/model.ts';
import type { TokenUsage } from '../pricing.ts';
import { generateLogged, type Logged } from '../recipes/generate.ts';
import { buildAdjustPrompt, buildRecipePrompt } from '../recipes/prompt.ts';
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
      ...buildRecipePrompt(
        recipe,
        data.profile,
        data.extraInstructions,
        data.references,
        data.request,
      ),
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
