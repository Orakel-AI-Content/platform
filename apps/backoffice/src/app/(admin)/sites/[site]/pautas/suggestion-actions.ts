'use server';

import {
  BRIEF_SUGGESTIONS_RECIPE_ID,
  BriefSuggestionsRecipeOutputSchema,
  RunRecipeRequestSchema,
  type BriefSuggestionsRecipeOutput,
} from '@orakel/generator-contract';
import { revalidatePath } from 'next/cache';

import { currentActor } from '@/auth/request-actor.ts';
import type { GenerationResult } from '@/components/generation/generationResult.ts';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import { getDb } from '@/db/client.ts';
import { can } from '@/domain/access/rbac.ts';
import { activeBriefTopics, createBriefs } from '@/domain/briefs/briefs.ts';
import {
  existingTopicsForGenerator,
  isSuggestionQuantity,
  newSuggestions,
} from '@/domain/briefs/suggestions.ts';
import { siteGenerationInputs } from '@/domain/generation/site-generation-inputs.ts';
import { runRecipe, type GeneratorFailure } from '@/domain/generator/client.ts';
import { getEnv } from '@/env.ts';

// "Sugerir pautas" da tela Pautas (workspace#169, R3), no molde das ações do perfil
// (`perfil/actions.ts`): a receita de sugestões recebe o perfil do site (sem instrução extra), a
// quantidade escolhida, a orientação como pedido livre e os temas das pautas não descartadas, e
// o site como origem, para a execução entrar no custo dele. Do lote, saem os temas iguais aos de
// uma pauta existente. Nada é gravado ao sugerir: só a aprovação cria pautas, no fim da fila. O
// `siteId` vem ligado pela página (`bind`), nunca do cliente.

type Result = GenerationResult<BriefSuggestionsRecipeOutput>;

const NO_SESSION = 'Sessão inválida; entre de novo.';
const FORBIDDEN = 'Você não tem permissão para cadastrar pautas neste site.';
const NOT_CONFIGURED = 'O motor de geração não está configurado neste ambiente.';
const INVALID_REQUEST = 'O pedido não é válido: confira a quantidade e a orientação.';
const UNREACHABLE = 'O motor de geração não respondeu. Confira se ele está no ar e tente de novo.';
const ENGINE_FAILED = 'O motor de geração não conseguiu concluir o pedido. Tente de novo.';
const INVALID_OUTPUT = 'O motor devolveu sugestões fora do formato da receita. Tente de novo.';

const failure = (message: string): Result => ({ ok: false, reason: 'failure', message });

function translate(error: GeneratorFailure): Result {
  if (error.kind === 'missing_sections') {
    return { ok: false, reason: 'missing_sections', missingSections: error.missingSections };
  }
  return failure(error.kind === 'unreachable' ? UNREACHABLE : ENGINE_FAILED);
}

/** O pedido da tela: quantidade (5, 10 ou 20) e orientação opcional. */
export type BriefSuggestionsRequest = { quantity: unknown; request: unknown };

/** Pede um lote de sugestões de pauta e devolve só as de tema novo. */
export async function suggestBriefsAction(siteId: string, value: unknown): Promise<Result> {
  const actor = await currentActor();
  if (!actor.ok) return failure(NO_SESSION);
  if (!can(actor.value, 'content.write')) return failure(FORBIDDEN);
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  if (baseUrl === undefined || token === undefined) return failure(NOT_CONFIGURED);

  const { quantity, request } = (value ?? {}) as Partial<BriefSuggestionsRequest>;
  if (!isSuggestionQuantity(quantity)) return failure(INVALID_REQUEST);
  const guidance = typeof request === 'string' ? request.trim() : '';

  const { db } = getDb();
  const topics = await activeBriefTopics(db, actor.value, siteId);
  if (!topics.ok) return failure(FORBIDDEN);
  const inputs = await siteGenerationInputs(db, siteId);
  const existingTopics = existingTopicsForGenerator(topics.value);
  const parsed = RunRecipeRequestSchema.safeParse({
    mode: 'generate',
    recipeId: BRIEF_SUGGESTIONS_RECIPE_ID,
    ...inputs,
    quantity,
    ...(existingTopics.length > 0 ? { existingTopics } : {}),
    ...(guidance === '' ? {} : { request: guidance }),
  });
  if (!parsed.success) return failure(INVALID_REQUEST);

  const result = await runRecipe({ baseUrl, token }, parsed.data);
  if (!result.ok) return translate(result.error);
  const output = BriefSuggestionsRecipeOutputSchema.safeParse(result.value.output);
  if (!output.success) return failure(INVALID_OUTPUT);
  const { recipe, summary } = result.value;
  return {
    ok: true,
    output: { topics: newSuggestions(output.data.topics, topics.value) },
    recipe,
    summary,
  };
}

/** A aprovação da tela: os temas marcados e o autor de todos. */
export type BriefSuggestionsApproval = { topics: unknown; authorId: unknown };

/** Cria as sugestões marcadas no fim da fila, com o autor escolhido, numa gravação só. */
export async function approveBriefSuggestionsAction(
  siteId: string,
  value: unknown,
): Promise<ActionResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: NO_SESSION };
  const { topics, authorId } = (value ?? {}) as Partial<BriefSuggestionsApproval>;
  const result = await getDb().db.transaction((tx) =>
    createBriefs(tx, actor.value, siteId, { topics, authorId }),
  );
  if (!result.ok) {
    return {
      ok: false,
      message: result.issues[0]?.message ?? 'Não foi possível cadastrar as pautas.',
    };
  }
  revalidatePath(`/sites/${siteId}/pautas`);
  const count = result.value.length;
  return {
    ok: true,
    message:
      count === 1
        ? '1 pauta entrou no fim da fila.'
        : `${String(count)} pautas entraram no fim da fila.`,
  };
}
