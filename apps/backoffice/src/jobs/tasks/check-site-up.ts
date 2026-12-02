import type { Task } from 'graphile-worker';

import type { Db } from '../../db/client.ts';
import { sitesForUpCheck } from '../../domain/builds/site-state.ts';
import { pingHeartbeat } from '@orakel/monitoring/heartbeat';

/** User-agent fixo da conferência: identifica o pedido nos logs e na regra da comprovação. */
export const SITE_UP_USER_AGENT = 'orakel-site-up-check';

/** Tempo limite do pedido da página inicial, bem abaixo do cron de 1 minuto. */
export const SITE_UP_TIMEOUT_MS = 10_000;

/** Nome do sinal de um site no vigia (`HEARTBEAT_BASE_URL/site-<id>`). */
export function siteUpSignal(siteId: string): string {
  return `site-${siteId}`;
}

export type CheckSiteUpTaskDeps = {
  db: Db;
  /** URL base do vigia; padrão `HEARTBEAT_BASE_URL`, lida a cada execução. */
  heartbeatBaseUrl?: () => string | undefined;
  /** Pedido da página e do sinal; falso nos testes. */
  fetch?: typeof fetch;
};

/** Pede a página inicial; devolve `undefined` se respondeu 2xx, ou o motivo da falha. */
async function failureOf(fetchImpl: typeof fetch, url: string): Promise<string | undefined> {
  try {
    const response = await fetchImpl(url, {
      headers: { 'user-agent': SITE_UP_USER_AGENT },
      signal: AbortSignal.timeout(SITE_UP_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok ? undefined : `respondeu ${response.status}`;
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return `sem resposta em ${SITE_UP_TIMEOUT_MS / 1000} s`;
    }
    return `falha de rede: ${String(error)}`;
  }
}

/**
 * Conferência de que o site está no ar (workspace#156), pelo cron de 1 minuto: para cada site
 * `publicado` com domínio, pede `https://<domínio>/` e, se vier 2xx, envia o sinal `site-<id>`
 * ao vigia, que avisa no Slack pela ausência dele. Sem `HEARTBEAT_BASE_URL`, não pede página
 * nenhuma. Falha de um site fica no log e não lança nem impede os outros: o sinal ausente já é o
 * aviso, e a próxima conferência é a do cron.
 */
export function createCheckSiteUpTask(deps: CheckSiteUpTaskDeps): Task {
  const baseUrlOf = deps.heartbeatBaseUrl ?? (() => process.env.HEARTBEAT_BASE_URL);
  const fetchImpl = deps.fetch ?? fetch;
  return async (_payload, helpers) => {
    const log = helpers.logger;
    const baseUrl = baseUrlOf();
    if (!baseUrl) {
      log.debug('conferência dos sites no ar desligada: HEARTBEAT_BASE_URL ausente');
      return;
    }
    for (const { siteId, domain } of await sitesForUpCheck(deps.db)) {
      if (domain === undefined) {
        log.info(`conferência no ar de ${siteId} pulada: site sem domínio`);
        continue;
      }
      const failure = await failureOf(fetchImpl, `https://${domain}/`);
      if (failure !== undefined) {
        log.warn(`site ${siteId} (${domain}) fora do ar: ${failure}`);
        continue;
      }
      if (!(await pingHeartbeat(baseUrl, siteUpSignal(siteId), fetchImpl))) {
        log.warn(`site ${siteId} (${domain}) no ar, mas o sinal ao vigia não foi aceito`);
      }
    }
  };
}
