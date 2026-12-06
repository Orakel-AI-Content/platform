import type { ReviewSourcesState } from '@/components/review/ReviewSources';
import { getContentResearch } from '@/domain/generator/client.ts';
import { getEnv } from '@/env.ts';

// Fontes do artigo na revisão (#1177, workspace#171): o motor guarda as páginas consultadas pela
// pesquisa, e o Backoffice só as consulta. A falha nunca chega à página: motor não configurado,
// sem resposta, recusando a credencial ou fora do contrato viram `unavailable`, e o bloco avisa;
// o resto da revisão segue. Ver as fontes exige o mesmo que ver a revisão: a página já conferiu.
// As taxonomias sugeridas, que vêm na mesma resposta, são de outro bloco (#1178).

/** As fontes de um conteúdo, num estado fechado; nunca lança. */
export async function readContentSources(
  siteId: string,
  contentId: number,
): Promise<ReviewSourcesState> {
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  if (baseUrl === undefined || token === undefined) return { state: 'unavailable' };
  const result = await getContentResearch({ baseUrl, token }, siteId, contentId);
  if (!result.ok) return { state: 'unavailable' };
  if (result.value.sources.length === 0) return { state: 'none' };
  return { state: 'sources', sources: result.value.sources };
}
