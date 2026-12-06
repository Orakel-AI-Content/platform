import type { ContentResearch, TaxonomySuggestion } from '@orakel/generator-contract';
import { cache } from 'react';

import type { ReviewSourcesState } from '@/components/review/ReviewSources';
import { getContentResearch } from '@/domain/generator/client.ts';
import { sameTaxonomyName } from '@/domain/content/taxonomies.ts';
import { getEnv } from '@/env.ts';

// Fontes e taxonomias sugeridas de um conteúdo na revisão (workspace#171): o motor as guarda nos
// resultados das etapas, e o Backoffice só as consulta (#1176). Uma leitura por página, para os
// blocos de fontes (#1177) e de sugestões (#1178). A falha nunca chega à página: motor não
// configurado, sem resposta, recusando a credencial ou fora do contrato viram `unavailable`, e
// cada bloco avisa; o resto da revisão segue. Ver exige o mesmo que ver a revisão.

export type ContentResearchState =
  { state: 'unavailable' } | { state: 'research'; research: ContentResearch };

/** Fontes e sugestões de um conteúdo, num estado fechado; nunca lança. */
export const readContentResearch = cache(
  async (siteId: string, contentId: number): Promise<ContentResearchState> => {
    const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
    if (baseUrl === undefined || token === undefined) return { state: 'unavailable' };
    const result = await getContentResearch({ baseUrl, token }, siteId, contentId);
    if (!result.ok) return { state: 'unavailable' };
    return { state: 'research', research: result.value };
  },
);

/**
 * As sugestões ainda não aplicadas: tira as do mesmo tipo e nome (sem diferenciar maiúsculas) de
 * uma taxonomia que a versão já tem, e as repetidas.
 */
export function pendingSuggestions(
  suggestions: readonly TaxonomySuggestion[],
  applied: readonly { kind: string; name: string }[],
): TaxonomySuggestion[] {
  const pending: TaxonomySuggestion[] = [];
  for (const suggestion of suggestions) {
    const same = (other: { kind: string; name: string }) =>
      other.kind === suggestion.kind && sameTaxonomyName(other.name, suggestion.name);
    if (!applied.some(same) && !pending.some(same)) pending.push(suggestion);
  }
  return pending;
}

/** As fontes (#1177) da leitura: sem nenhuma, `none`; o motor fora do ar segue `unavailable`. */
export function sourcesState(state: ContentResearchState): ReviewSourcesState {
  if (state.state === 'unavailable') return state;
  const { sources } = state.research;
  return sources.length === 0 ? { state: 'none' } : { state: 'sources', sources };
}
