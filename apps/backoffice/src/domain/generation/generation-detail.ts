import type { Result } from '@orakel/content-model';
import type { ArticleProductionCost, Run } from '@orakel/generator-contract';

import { requireRole, type Actor } from '../access/rbac.ts';
import { getArticleCost, getRun, type GeneratorClientOptions } from '../generator/client.ts';

// Detalhe de uma geração da tela "Custo da geração" (#1127, workspace#167 e #166): o painel
// lateral pede só a linha aberta. A geração assistida é a execução registrada pelo motor; o
// artigo é a produção da linha, lida do custo do conteúdo por etapa. O site é conferido na
// origem: a execução de outro site, ou a produção que não está entre as do conteúdo deste site,
// é "não encontrada", mesmo com o id certo. Qualquer falha do motor (fora do ar, sem
// configuração, credencial recusada, fora do contrato) é "indisponível": o painel avisa e fecha.
// A linha de produção sem conteúdo entregue não chega aqui: o motor só a liga ao conteúdo
// quando ela conclui, e o painel mostra o que a própria linha traz.

/** Linha aberta no painel: a execução, ou a produção com o conteúdo que ela entregou. */
export type GenerationRef =
  | { kind: 'recipe_run'; runId: string }
  | { kind: 'article_production'; productionId: string; contentId: number };

export type GenerationDetail =
  | { state: 'run'; run: Run }
  | { state: 'article'; production: ArticleProductionCost }
  | { state: 'not_found' }
  | { state: 'unavailable' };

const NOT_FOUND: GenerationDetail = { state: 'not_found' };
const UNAVAILABLE: GenerationDetail = { state: 'unavailable' };

async function detailOf(
  options: GeneratorClientOptions,
  siteId: string,
  ref: GenerationRef,
): Promise<GenerationDetail> {
  if (ref.kind === 'recipe_run') {
    const result = await getRun(options, ref.runId);
    if (!result.ok) return UNAVAILABLE;
    return result.value.source?.siteId === siteId ? { state: 'run', run: result.value } : NOT_FOUND;
  }
  const result = await getArticleCost(options, siteId, ref.contentId);
  if (!result.ok) return UNAVAILABLE;
  if (result.value.siteId !== siteId) return NOT_FOUND;
  const production = result.value.productions.find(
    (item) => item.productionId === ref.productionId,
  );
  return production === undefined ? NOT_FOUND : { state: 'article', production };
}

/**
 * O detalhe de uma geração do site, num estado fechado. Ver o detalhe exige o mesmo que ver a
 * tela de custo (`site.read`). Sem motor configurado (`options` nulo), indisponível.
 */
export async function readGenerationDetail(
  actor: Actor,
  options: GeneratorClientOptions | null,
  siteId: string,
  ref: GenerationRef,
): Promise<Result<GenerationDetail>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  if (options === null) return { ok: true, value: UNAVAILABLE };
  return { ok: true, value: await detailOf(options, siteId, ref) };
}
