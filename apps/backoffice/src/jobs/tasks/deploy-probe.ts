import type { Task } from 'graphile-worker';

/** Nome da task de sonda: o `bin/probe.ts` a enfileira, e só o backoffice-worker a registra. */
export const DEPLOY_PROBE_TASK = 'deploy-probe';

/**
 * Sonda do processamento em segundo plano (workspace#132): não faz nada além de concluir, e o
 * Graphile Worker apaga o job concluído. Não grava nada fora da fila.
 */
export const deployProbe: Task = (_payload, helpers) => {
  helpers.logger.info('sonda do deploy processada');
  return Promise.resolve();
};
