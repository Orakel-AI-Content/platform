import { ArticleAssessmentSchema } from '@orakel/generator-contract';
import { z } from 'zod';

import { hasBearer } from '@/auth/internal-tokens.ts';
import { getDb } from '@/db/client.ts';
import { GENERATOR_ACTOR } from '@/domain/access/rbac.ts';
import type { ContentEdit } from '@/domain/content/contents.ts';
import { createForReview } from '@/domain/content/generated.ts';
import { parseInput } from '@/domain/content/write.ts';
import { getEnv } from '@/env.ts';
import { problem } from '@/lib/problem.ts';

export const dynamic = 'force-dynamic';

// Só o envelope: o conteúdo em si é validado pelo domínio, com a mesma regra da tela. A
// avaliação é formato do contrato do motor: fora dele, a entrega é recusada aqui, com 400.
const Body = z.object({
  siteId: z.string().min(1),
  /** Chave de entrega do motor: repetir a mesma no site devolve o conteúdo já criado. */
  deliveryKey: z.string().min(1).max(200).optional(),
  content: z.looseObject({ blocks: z.array(z.looseObject({})) }),
  /** Avaliação do artigo (workspace#172): gravada na versão criada, no lugar do parecer. */
  assessment: ArticleAssessmentSchema.optional(),
});

/**
 * Criação de conteúdo pelo gerador, na rede interna (o hostname público bloqueia
 * /api/internal), com o token do gerador. O conteúdo nasce `em_revisao` em nome do
 * `GENERATOR_ACTOR`, que não aprova nem publica (RN-GEN-02). Com `deliveryKey`, a entrega é
 * idempotente no site (`createForReview`); com `assessment`, a avaliação fica na versão criada.
 */
export async function POST(request: Request): Promise<Response> {
  if (!hasBearer(request.headers.get('authorization'), getEnv().GENERATOR_TOKEN)) {
    return problem(401, 'Token do gerador inválido');
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return problem(400, 'Corpo não é JSON');
  }
  const body = parseInput(Body, json);
  if (!body.ok) return problem(400, 'Corpo inválido', body.issues);

  const { siteId, deliveryKey, content, assessment } = body.value;
  const result = await createForReview(
    getDb().db,
    GENERATOR_ACTOR,
    siteId,
    content as unknown as ContentEdit,
    {
      ...(deliveryKey === undefined ? {} : { deliveryKey }),
      ...(assessment === undefined ? {} : { assessment }),
    },
  );
  if (!result.ok) {
    const notFound = result.issues.some((issue) => issue.code === 'site.not_found');
    return notFound
      ? problem(404, 'Site não encontrado')
      : problem(422, 'Conteúdo inválido', result.issues);
  }
  // 201 na criação; 200 na repetição de uma chave de entrega, com o mesmo corpo.
  const { id, version, created } = result.value;
  return Response.json(
    { id, version },
    { status: created ? 201 : 200, headers: { 'cache-control': 'no-store' } },
  );
}
