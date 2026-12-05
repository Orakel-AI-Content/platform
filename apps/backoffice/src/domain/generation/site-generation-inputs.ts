import type { Profile, ProduceArticleRequest, RunSource } from '@orakel/generator-contract';

import type { Executor } from '../../db/client.ts';
import { extraInstructionForGenerator, type ExtraInstructionKind } from './extra-instructions.ts';
import { siteProfileForGenerator } from './site-profile.ts';

// Ponto único das entradas de uma geração de site (workspace#166, R1 e R2): toda geração de
// site monta perfil, instrução extra do tipo de texto e origem por aqui, lidos do banco a cada
// chamada, sem cache. Não conhece receita, modo nem pipeline: isso é de cada ação. Sem ator,
// como `siteProfileForGenerator`: a permissão fica em quem dispara a geração.

/**
 * Entradas comuns a `RunRecipeRequest` e `ProduceArticleRequest`: espalhe-as no pedido de
 * receita; no de artigo, `source.siteId` é o `siteId` do pedido.
 */
export type SiteGenerationInputs = Pick<ProduceArticleRequest, 'profile' | 'extraInstructions'> & {
  source: RunSource;
};

/**
 * Perfil salvo, instrução extra do tipo (ausente se não houver) e origem do site. Sem `kind`
 * (geração sem tipo de instrução extra, como as sugestões de pauta), só perfil e origem.
 */
export async function siteGenerationInputs(
  db: Executor,
  siteId: string,
  kind?: ExtraInstructionKind,
): Promise<SiteGenerationInputs> {
  // Em sequência: o executor pode ser uma transação, que não aceita consultas simultâneas.
  const profile = await siteProfileForGenerator(db, siteId);
  const extraInstructions =
    kind === undefined ? undefined : await extraInstructionForGenerator(db, siteId, kind);
  return toGenerationInputs(siteId, profile, extraInstructions);
}

/** Sem instrução, a chave fica fora do objeto: nem texto vazio nem `undefined` explícito. */
export function toGenerationInputs(
  siteId: string,
  profile: Profile,
  extraInstructions: string | undefined,
): SiteGenerationInputs {
  const text = extraInstructions?.trim();
  return {
    profile,
    ...(text ? { extraInstructions: text } : {}),
    source: { siteId },
  };
}
