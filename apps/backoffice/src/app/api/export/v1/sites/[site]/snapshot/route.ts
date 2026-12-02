import { hasBearer } from '@/auth/internal-tokens.ts';
import { getDb } from '@/db/client.ts';
import { openSnapshot } from '@/domain/export/snapshot.ts';
import { getEnv } from '@/env.ts';
import { problem } from '@/lib/problem.ts';

export const dynamic = 'force-dynamic';

/**
 * Snapshot do site publicado, em NDJSON: header, entidades, end. Só na rede interna (o
 * hostname público bloqueia /api/export), com o token de um dos dois consumidores: o build
 * (render do site-builder, `EXPORT_BUILD_TOKEN`) e o motor de geração, que lê o publicado
 * (`GENERATOR_TOKEN`, ADR 0034 da raiz).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ site: string }> },
): Promise<Response> {
  const env = getEnv();
  const authorization = request.headers.get('authorization');
  if (
    !hasBearer(authorization, env.EXPORT_BUILD_TOKEN) &&
    !hasBearer(authorization, env.GENERATOR_TOKEN)
  ) {
    return problem(401, 'Token de exportação inválido');
  }
  const { site } = await context.params;
  const snapshot = await openSnapshot(getDb().db, site);
  if (!snapshot.ok) return problem(404, 'Site não encontrado');
  return new Response(snapshot.value, {
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
  });
}
