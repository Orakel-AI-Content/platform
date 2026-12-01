'use server';

import {
  EXAMPLE_RECIPE_ID,
  ExampleRecipeOutputSchema,
  RunRecipeRequestSchema,
  type ExampleRecipeOutput,
  type RunRecipeRequest,
} from '@orakel/generator-contract';

import { currentActor } from '@/auth/request-actor.ts';
import type { AdjustRequest, GenerationResult } from '@/components/generation/generationResult.ts';
import { runRecipe, type GeneratorFailure } from '@/domain/generator/client.ts';
import { getEnv } from '@/env.ts';

// Ações da tela de exemplo da geração assistida (#1028): exigem sessão, montam o pedido da
// receita de exemplo com o perfil e a instrução digitados na tela e traduzem o resultado do
// cliente do motor para o painel comum. Sem `source`: a tela não pertence a site, e a execução
// fica fora dos totais. Nada é gravado; quem aceita é a tela. O valor chega do cliente sem tipo
// garantido, por isso o pedido passa pelo contrato antes de sair.

type Result = GenerationResult<ExampleRecipeOutput>;

/** Perfil e instrução extra digitados na tela. */
export type ExampleInputs = { profile: unknown; extraInstructions?: unknown };

const NO_SESSION = 'Sessão inválida; entre de novo.';
const NOT_CONFIGURED = 'O motor de geração não está configurado neste ambiente.';
const INVALID_REQUEST = 'O pedido não é válido: confira o perfil, a instrução e o comentário.';
const UNREACHABLE = 'O motor de geração não respondeu. Confira se ele está no ar e tente de novo.';
const ENGINE_FAILED = 'O motor de geração não conseguiu concluir o pedido. Tente de novo.';
const INVALID_OUTPUT = 'O motor devolveu uma proposta fora do formato da receita. Tente de novo.';

const failure = (message: string): Result => ({ ok: false, reason: 'failure', message });

function translate(error: GeneratorFailure): Result {
  if (error.kind === 'missing_sections') {
    return { ok: false, reason: 'missing_sections', missingSections: error.missingSections };
  }
  return failure(error.kind === 'unreachable' ? UNREACHABLE : ENGINE_FAILED);
}

async function execute(request: unknown): Promise<Result> {
  const actor = await currentActor();
  if (!actor.ok) return failure(NO_SESSION);
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  if (baseUrl === undefined || token === undefined) return failure(NOT_CONFIGURED);
  const parsed = RunRecipeRequestSchema.safeParse(request);
  if (!parsed.success) return failure(INVALID_REQUEST);

  const result = await runRecipe({ baseUrl, token }, parsed.data satisfies RunRecipeRequest);
  if (!result.ok) return translate(result.error);
  const output = ExampleRecipeOutputSchema.safeParse(result.value.output);
  if (!output.success) return failure(INVALID_OUTPUT);
  const { recipe, summary } = result.value;
  return { ok: true, output: output.data, recipe, summary };
}

const extra = ({ extraInstructions }: ExampleInputs) =>
  extraInstructions === '' ? undefined : extraInstructions;

/** Pede a primeira proposta da receita de exemplo. */
export async function generateExampleAction(inputs: ExampleInputs): Promise<Result> {
  return execute({
    mode: 'generate',
    recipeId: EXAMPLE_RECIPE_ID,
    profile: inputs.profile,
    extraInstructions: extra(inputs),
  });
}

/** Pede uma nova proposta a partir da atual, do comentário e do resumo anterior. */
export async function adjustExampleAction(
  inputs: ExampleInputs,
  request: AdjustRequest<ExampleRecipeOutput>,
): Promise<Result> {
  return execute({
    mode: 'adjust',
    recipeId: EXAMPLE_RECIPE_ID,
    profile: inputs.profile,
    extraInstructions: extra(inputs),
    currentOutput: request.currentOutput,
    comment: request.comment,
    summary: request.summary,
  });
}
