import type { ProgressReader } from '@/domain/briefs/brief-state.ts';
import { getProductionProgress } from '@/domain/generator/client.ts';
import { getEnv } from '@/env.ts';

// O leitor do andamento no motor, o mesmo para a fila e para a página da pauta (workspace#174).

/** Leitor do andamento no motor, ou nulo quando ele não está configurado neste ambiente. */
export function progressReader(): ProgressReader | null {
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  if (baseUrl === undefined || token === undefined) return null;
  return (productionId) => getProductionProgress({ baseUrl, token }, productionId);
}
