import type { Task } from 'graphile-worker';

import { FixedMessageError } from '../../sentry.ts';

/**
 * Task do erro de teste do motor (platform#1091): o `bin/error-test.ts` a enfileira numa tentativa
 * só, e o runner do `generator` no ar a pega.
 */
export const ERROR_TEST_TASK = 'error-test';

/** Mensagem fixa: diz que é diagnóstico, para ninguém tratar como incidente. */
export const ERROR_TEST_MESSAGE =
  'Erro de teste de diagnóstico (generator): provocado de propósito pelo comando error-test; não é falha real.';

/**
 * Lança o erro de teste. Sem nova tentativa (o job tem `max_attempts` 1), a falha é definitiva e
 * chega ao Sentry pelo mesmo `job:failed` de um erro real (`reportJobFailures`); a mensagem vai
 * inteira, por ser um `FixedMessageError`.
 */
export function createErrorTestTask(): Task {
  return () => Promise.reject(new FixedMessageError(ERROR_TEST_MESSAGE));
}
