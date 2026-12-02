import type { Task } from 'graphile-worker';
import type { Logger } from 'pino';

import { pingHeartbeat } from '@orakel/monitoring/heartbeat';

/** Sinal de vida do motor (platform#1092), pelo cron do runner: só sai com a fila rodando. */
export const HEARTBEAT_TASK = 'heartbeat';

/** Nome do sinal no Healthchecks.io: período de 5 minutos e tolerância de 9. */
export const HEARTBEAT_NAME = 'generator';

export interface HeartbeatDeps {
  logger: Logger;
  /** HEARTBEAT_BASE_URL; sem ela, a task sai sem enviar nada. Contém a ping key: nunca vai para log. */
  heartbeatBaseUrl: string | undefined;
  /** Só para os testes; em produção, o fetch global. */
  fetch?: typeof fetch;
}

/** Envia o sinal `generator`. Nunca lança: falha de envio não derruba o job nem o runner. */
export function createHeartbeatTask(deps: HeartbeatDeps): Task {
  const { logger, heartbeatBaseUrl, fetch: fetchImpl = fetch } = deps;
  return async () => {
    if (heartbeatBaseUrl === undefined) {
      logger.debug({ task: HEARTBEAT_TASK }, 'sinal de vida desligado');
      return;
    }
    const sent = await pingHeartbeat(heartbeatBaseUrl, HEARTBEAT_NAME, fetchImpl);
    if (sent) logger.debug({ task: HEARTBEAT_TASK }, 'sinal de vida enviado');
    else logger.warn({ task: HEARTBEAT_TASK }, 'sinal de vida não enviado');
  };
}
