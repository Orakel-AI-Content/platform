import { hasBearer } from '@/auth/internal-tokens.ts';
import { getEnv } from '@/env.ts';
import { errorTestMessage } from '@/jobs/tasks/error-test.ts';
import { problem } from '@/lib/problem.ts';

export const dynamic = 'force-dynamic';

/**
 * Erro de teste do web (workspace#154), chamado pelo `bin/error-test.ts` na rede interna (o
 * hostname público bloqueia /api/internal), com o token do gerador: o comando roda no container
 * do backoffice-worker, o consumidor desse token. Com o token, lança de propósito, e o Sentry
 * recebe o erro pelo `onRequestError` (`instrumentation.ts`), como um erro real de requisição.
 */
export function POST(request: Request): Response {
  if (!hasBearer(request.headers.get('authorization'), getEnv().GENERATOR_TOKEN)) {
    return problem(401, 'Token do gerador inválido');
  }
  throw new Error(errorTestMessage('web'));
}
