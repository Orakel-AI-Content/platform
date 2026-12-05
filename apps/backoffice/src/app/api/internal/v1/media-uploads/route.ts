import { z } from 'zod';

import { hasBearer } from '@/auth/internal-tokens.ts';
import { getDb } from '@/db/client.ts';
import { GENERATOR_ACTOR } from '@/domain/access/rbac.ts';
import { parseInput } from '@/domain/content/write.ts';
import { getUploads, registerUpload } from '@/domain/media/upload.ts';
import { getEnv } from '@/env.ts';
import { problem } from '@/lib/problem.ts';
import { createS3Client, s3ObjectStore } from '@/lib/s3.ts';

export const dynamic = 'force-dynamic';

// Envios de mídia do motor (ADR 0036 da raiz), na rede interna (o hostname público bloqueia
// /api/internal), com o token do gerador. O motor grava o arquivo cru em
// `media-originals/uploads/`; aqui ele registra o envio, que segue a ingestão do envio manual,
// e consulta o estado até a mídia ficar pronta ou ser recusada.

const Body = z.object({
  siteId: z.string().min(1),
  uploadKey: z.string().min(1).max(300),
  originalName: z.string().min(1),
});

const Query = z.object({ siteId: z.string().min(1), key: z.string().min(1).max(300) });

const NO_STORE = { 'cache-control': 'no-store' };

let store: ReturnType<typeof s3ObjectStore> | undefined;

function authorized(request: Request): boolean {
  return hasBearer(request.headers.get('authorization'), getEnv().GENERATOR_TOKEN);
}

/**
 * Registra um envio que o motor já gravou: 201 na criação, 200 na repetição da chave, com o
 * mesmo corpo. Chave fora de `uploads/<site>/`, nome inválido ou arquivo ausente: 422.
 */
export async function POST(request: Request): Promise<Response> {
  if (!authorized(request)) return problem(401, 'Token do gerador inválido');

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return problem(400, 'Corpo não é JSON');
  }
  const body = parseInput(Body, json);
  if (!body.ok) return problem(400, 'Corpo inválido', body.issues);

  const { siteId, uploadKey, originalName } = body.value;
  store ??= s3ObjectStore(createS3Client(getEnv()));
  const result = await registerUpload({ db: getDb().db, store }, GENERATOR_ACTOR, siteId, {
    uploadKey,
    originalName,
  });
  if (!result.ok) {
    const notFound = result.issues.some((issue) => issue.code === 'site.not_found');
    return notFound
      ? problem(404, 'Site não encontrado')
      : problem(422, 'Envio recusado', result.issues);
  }
  return Response.json(
    { uploadKey: result.value.uploadKey, status: 'processando' },
    { status: result.value.created ? 201 : 200, headers: NO_STORE },
  );
}

/**
 * Estado de um envio do site (`?siteId=&key=`): `processando`, `pronta` com o id da mídia ou
 * `recusada` com o motivo. Chave de outro site ou inexistente: 404.
 */
export async function GET(request: Request): Promise<Response> {
  if (!authorized(request)) return problem(401, 'Token do gerador inválido');

  const params = new URL(request.url).searchParams;
  const query = parseInput(Query, { siteId: params.get('siteId'), key: params.get('key') });
  if (!query.ok) return problem(400, 'Consulta inválida', query.issues);

  const { siteId, key } = query.value;
  const result = await getUploads(getDb().db, GENERATOR_ACTOR, siteId, [key]);
  if (!result.ok) return problem(400, 'Consulta recusada', result.issues);
  const [upload] = result.value;
  if (upload === undefined) return problem(404, 'Envio não encontrado');

  const { uploadKey, status, reason, mediaId } = upload;
  const state =
    status === 'pronta'
      ? { uploadKey, status, mediaId }
      : status === 'recusada'
        ? { uploadKey, status, reason }
        : { uploadKey, status };
  return Response.json(state, { headers: NO_STORE });
}
