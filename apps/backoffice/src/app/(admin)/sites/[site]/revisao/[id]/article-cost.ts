import type { ReviewCostState } from '@/components/review/ReviewCost';
import { getArticleCost } from '@/domain/generator/client.ts';
import { getEnv } from '@/env.ts';

// Custo do artigo na revisão (#1125): o motor é quem registra e soma o custo (workspace#185), e o
// Backoffice só o consulta. A falha nunca chega à página: motor não configurado, sem resposta,
// recusando a credencial ou fora do contrato viram `unavailable`, e o bloco avisa; o resto da
// revisão segue. Ver o custo exige o mesmo que ver a revisão: a página já conferiu.

/** O custo de um conteúdo por produção e por etapa, num estado fechado; nunca lança. */
export async function readArticleCost(siteId: string, contentId: number): Promise<ReviewCostState> {
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  if (baseUrl === undefined || token === undefined) return { state: 'unavailable' };
  const result = await getArticleCost({ baseUrl, token }, siteId, contentId);
  if (!result.ok) return { state: 'unavailable' };
  if (result.value.productions.length === 0) return { state: 'none' };
  return { state: 'cost', cost: result.value };
}
