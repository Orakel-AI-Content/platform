import type { Task } from 'graphile-worker';

/**
 * Tasks do erro de teste (workspace#154): o `bin/error-test.ts` as enfileira numa tentativa só.
 * Uma por processo, porque o Graphile Worker só entrega o job a quem registrou a task: a do
 * worker fica só no backoffice-worker, a do build-runner só no build-runner.
 */
export const ERROR_TEST_WORKER_TASK = 'error-test-worker';
export const ERROR_TEST_BUILD_RUNNER_TASK = 'error-test-build-runner';

/** Parte de origem do erro de teste, com o nome da tag `part` do Sentry. */
export type ErrorTestPart = 'web' | 'worker' | 'build-runner';

/** Mensagem dos três erros de teste: diz que é diagnóstico, para ninguém tratar como incidente. */
export function errorTestMessage(part: ErrorTestPart): string {
  return `Erro de teste de diagnóstico (${part}): provocado de propósito pelo comando error-test; não é falha real.`;
}

/**
 * Lança o erro de teste. Sem nova tentativa (o job tem `max_attempts` 1), a falha é definitiva e
 * chega ao Sentry pelo mesmo `job:failed` de um erro real (`reportJobFailures`).
 */
export function createErrorTestTask(part: Exclude<ErrorTestPart, 'web'>): Task {
  return () => Promise.reject(new Error(errorTestMessage(part)));
}
