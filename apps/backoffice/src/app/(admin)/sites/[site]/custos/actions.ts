'use server';

import { currentActor } from '@/auth/request-actor.ts';
import {
  readGenerationDetail,
  type GenerationDetail,
  type GenerationRef,
} from '@/domain/generation/generation-detail.ts';
import { getEnv } from '@/env.ts';

// Detalhe de uma geração no painel da tela "Custo da geração" (#1127): o domínio confere
// `site.read` e o site da geração; aqui só a sessão e o cliente do motor. Sem sessão ou sem
// permissão, `null`, e o painel trata como indisponível. O valor chega do cliente sem tipo
// garantido: o cliente do motor confere o formato dos ids antes de chamar.

/** O detalhe da linha aberta, num estado fechado; nunca lança por falha do motor. */
export async function generationDetailAction(
  siteId: string,
  ref: GenerationRef,
): Promise<GenerationDetail | null> {
  const actor = await currentActor();
  if (!actor.ok) return null;
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  const options = baseUrl === undefined || token === undefined ? null : { baseUrl, token };
  const result = await readGenerationDetail(actor.value, options, siteId, ref);
  return result.ok ? result.value : null;
}
