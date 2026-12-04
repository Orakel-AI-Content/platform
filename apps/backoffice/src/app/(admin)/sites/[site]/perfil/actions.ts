'use server';

import {
  RunRecipeRequestSchema,
  SITE_PROFILE_RECIPE_ID,
  SiteProfileRecipeOutputSchema,
  type RunRecipeRequest,
  type SiteProfileRecipeOutput,
} from '@orakel/generator-contract';

import { currentActor } from '@/auth/request-actor.ts';
import type { AdjustRequest, GenerationResult } from '@/components/generation/generationResult.ts';
import { can } from '@/domain/access/rbac.ts';
import { runRecipe, type GeneratorFailure } from '@/domain/generator/client.ts';
import { getEnv } from '@/env.ts';

// Ações do "Propor com IA" do perfil do site (workspace#165, R2; platform#1112), no molde das da
// tela de exemplo (`teste-de-geracao/actions.ts`): a descrição curta digitada vai como pedido
// livre (`request`) à receita do perfil, com o perfil vazio, para a ficha de fatos nunca sair, e
// com o site como origem, para a execução entrar no custo dele. O `siteId` vem ligado pela página
// (`bind`), nunca do cliente. Nada é gravado: quem aceita é a tela, e quem salva é o formulário.

type Result = GenerationResult<SiteProfileRecipeOutput>;

const NO_SESSION = 'Sessão inválida; entre de novo.';
const FORBIDDEN = 'Você não tem permissão para editar o perfil deste site.';
const NOT_CONFIGURED = 'O motor de geração não está configurado neste ambiente.';
const INVALID_REQUEST = 'O pedido não é válido: confira a descrição curta e o comentário.';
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
  if (!can(actor.value, 'content.write')) return failure(FORBIDDEN);
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  if (baseUrl === undefined || token === undefined) return failure(NOT_CONFIGURED);
  const parsed = RunRecipeRequestSchema.safeParse(request);
  if (!parsed.success) return failure(INVALID_REQUEST);

  const result = await runRecipe({ baseUrl, token }, parsed.data satisfies RunRecipeRequest);
  if (!result.ok) return translate(result.error);
  const output = SiteProfileRecipeOutputSchema.safeParse(result.value.output);
  if (!output.success) return failure(INVALID_OUTPUT);
  const { recipe, summary } = result.value;
  return { ok: true, output: output.data, recipe, summary };
}

/** Campos comuns: a receita do perfil, a descrição como pedido, perfil vazio e a origem. */
const base = (siteId: string, description: unknown) => ({
  recipeId: SITE_PROFILE_RECIPE_ID,
  profile: {},
  request: description,
  source: { siteId },
});

/** Pede a primeira proposta das cinco seções a partir da descrição curta. */
export async function generateSiteProfileAction(
  siteId: string,
  description: unknown,
): Promise<Result> {
  return execute({ mode: 'generate', ...base(siteId, description) });
}

/** Pede uma nova proposta a partir da atual, do comentário e do resumo anterior. */
export async function adjustSiteProfileAction(
  siteId: string,
  description: unknown,
  request: AdjustRequest<SiteProfileRecipeOutput>,
): Promise<Result> {
  return execute({
    mode: 'adjust',
    ...base(siteId, description),
    currentOutput: request.currentOutput,
    comment: request.comment,
    summary: request.summary,
  });
}
