import type { Result } from '@orakel/content-model';
import {
  CORRECTION_PIPELINE_ID,
  ProduceArticleRequestSchema,
  type ProduceArticleRequest,
} from '@orakel/generator-contract';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { Db, Executor } from '../../db/client.ts';
import { contentVersions, correctionRequests, reviews } from '../../db/schema/index.ts';
import { GENERATOR_ACTOR, requireRole, type Actor } from '../access/rbac.ts';
import type { ArticleProducer } from '../briefs/dispatch.ts';
import { siteGenerationInputs } from '../generation/site-generation-inputs.ts';
import { resourcesFor } from '../sites/sites.ts';

// Correção pelo motor (workspace#172, R4): a devolução que pede a correção automática grava o
// pedido e enfileira `request-correction` na mesma transação; o job pede ao motor a produção no
// pipeline `correction`, com a versão devolvida, o comentário, o perfil, a instrução extra de
// artigo e os tipos de bloco do site, e grava o id da produção. Uma tentativa por devolução:
// recusa do motor, ou motor não configurado, fica no pedido e o artigo continua devolvido. A
// versão corrigida chega pela rota interna de versões (`correctForReview`). Não vai para o site.

export const REQUEST_CORRECTION_TASK = 'request-correction';

export type RequestCorrectionPayload = { requestId: number };

/** A devolução que pede a correção: quem chama (`returnVersion`) já conferiu permissão e versão. */
export type CorrectionRequestInput = {
  siteId: string;
  contentId: number;
  baseVersion: number;
  reviewId: number;
  createdBy: string;
};

/**
 * Grava o pedido de correção da devolução e enfileira `request-correction`, tudo em `tx`. Um
 * pedido por devolução: repetido para a mesma revisão, devolve o já gravado, e o job, com
 * `job_key` pela revisão e `unsafe_dedupe`, não é criado de novo, nem com o primeiro rodando.
 */
export async function enqueueCorrectionRequest(
  tx: Executor,
  input: CorrectionRequestInput,
): Promise<{ requestId: number }> {
  const [inserted] = await tx
    .insert(correctionRequests)
    .values(input)
    .onConflictDoNothing({ target: correctionRequests.reviewId })
    .returning({ id: correctionRequests.id });
  const requestId = inserted?.id ?? (await requestOfReview(tx, input.reviewId));
  const payload: RequestCorrectionPayload = { requestId };
  await tx.execute(sql`
    select graphile_worker.add_job(
      identifier => ${REQUEST_CORRECTION_TASK},
      payload => ${JSON.stringify(payload)}::json,
      max_attempts => 1,
      job_key => ${`${REQUEST_CORRECTION_TASK}:${String(input.reviewId)}`},
      job_key_mode => 'unsafe_dedupe'
    )`);
  return { requestId };
}

async function requestOfReview(tx: Executor, reviewId: number): Promise<number> {
  const [row] = await tx
    .select({ id: correctionRequests.id })
    .from(correctionRequests)
    .where(eq(correctionRequests.reviewId, reviewId));
  if (row === undefined) throw new Error(`Pedido de correção da revisão ${reviewId} sumiu`);
  return row.id;
}

/**
 * O que o job fez: pediu a produção, gravou a falha, ou não fez nada porque o pedido já tinha
 * desfecho (job repetido).
 */
export type CorrectionRequestOutcome =
  | { status: 'requested'; productionId: string }
  | { status: 'failed'; failure: string }
  | { status: 'skipped' };

/**
 * Pede ao motor a produção da correção do pedido `requestId`. A linha do pedido fica travada
 * durante a chamada (no máximo o prazo do cliente): dois jobs do mesmo pedido não pedem duas
 * produções, porque o segundo espera e já encontra o desfecho. `produce` nulo é o motor não
 * configurado. A falha é gravada no pedido e devolvida como desfecho, não como recusa: não há
 * nova tentativa. Exige `content.write`.
 */
export async function requestCorrection(
  db: Db,
  actor: Actor,
  requestId: number,
  produce: ArticleProducer | null,
): Promise<Result<CorrectionRequestOutcome>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;

  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(correctionRequests)
      .where(eq(correctionRequests.id, requestId))
      .for('update');
    if (request === undefined) {
      return {
        ok: false,
        issues: [
          {
            code: 'correction.not_found',
            message: `Pedido de correção ${requestId} não encontrado`,
            path: [],
          },
        ],
      };
    }
    if (request.productionId !== null || request.failure !== null) {
      return { ok: true, value: { status: 'skipped' } };
    }

    const fail = async (
      code: string,
      message: string,
    ): Promise<Result<CorrectionRequestOutcome>> => {
      const failure = `${code}: ${message}`;
      await tx
        .update(correctionRequests)
        .set({ failure, updatedAt: new Date() })
        .where(eq(correctionRequests.id, requestId));
      return { ok: true, value: { status: 'failed', failure } };
    };

    if (produce === null) {
      return fail(
        'correction.generator_not_configured',
        'O motor de geração não está configurado no Backoffice',
      );
    }
    const parsed = ProduceArticleRequestSchema.safeParse(await correctionProduction(tx, request));
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ');
      return fail('correction.invalid_request', detail);
    }
    const produced = await produce(parsed.data);
    if (!produced.ok) {
      return fail(`correction.generator_${produced.error.kind}`, produced.error.message);
    }
    await tx
      .update(correctionRequests)
      .set({ productionId: produced.value.productionId, updatedAt: new Date() })
      .where(eq(correctionRequests.id, requestId));
    return { ok: true, value: { status: 'requested', productionId: produced.value.productionId } };
  });
}

/**
 * Pedido de produção `correction` do pedido: a versão devolvida (os dados, sem id), o comentário
 * da devolução, o perfil, a instrução extra de artigo e os tipos de bloco do site. A pauta é o
 * título da versão devolvida, porque o contrato exige uma em todo pedido.
 */
async function correctionProduction(
  tx: Executor,
  request: typeof correctionRequests.$inferSelect,
): Promise<ProduceArticleRequest> {
  const { siteId, contentId, baseVersion } = request;
  const [row] = await tx
    .select({ data: contentVersions.data, comment: reviews.comment })
    .from(reviews)
    .innerJoin(
      contentVersions,
      and(
        eq(contentVersions.siteId, reviews.siteId),
        eq(contentVersions.contentId, reviews.contentId),
        eq(contentVersions.version, reviews.version),
      ),
    )
    .where(eq(reviews.id, request.reviewId));
  // A revisão e a versão devolvida são chaves estrangeiras do pedido: não somem.
  if (row === undefined) throw new Error(`Devolução ${request.reviewId} do pedido sumiu`);
  const { source, ...inputs } = await siteGenerationInputs(tx, siteId, 'article');
  const { blockTypes } = await resourcesFor(tx, siteId);
  return {
    siteId: source.siteId,
    pipelineId: CORRECTION_PIPELINE_ID,
    brief: row.data.title,
    ...(blockTypes.length > 0 ? { blockTypes: [...blockTypes] } : {}),
    correction: {
      contentId,
      baseVersion,
      // A devolução exige o comentário (ADR 0020).
      comment: row.comment ?? '',
      version: row.data,
    },
    ...inputs,
  };
}

/** Versão criada pela correção do motor e a devolução que a pediu. */
export type MotorCorrection = {
  contentId: number;
  version: number;
  reviewer: string;
  comment: string;
};

/**
 * Versões criadas pela correção do motor nos conteúdos `contentIds`, derivadas na leitura e
 * nunca gravadas: a N+1 do `generator` sobre a versão-base de um pedido. A rota interna só grava
 * sobre a devolução pendente, então a N+1 do gerador é a correção; uma N+1 salva por uma pessoa
 * (correção pedida que falhou ou não chegou) não conta. Sem permissão: quem chama já conferiu.
 */
export async function motorCorrections(
  db: Executor,
  siteId: string,
  contentIds: readonly number[],
): Promise<MotorCorrection[]> {
  if (contentIds.length === 0) return [];
  const rows = await db
    .select({
      contentId: correctionRequests.contentId,
      version: contentVersions.version,
      reviewer: reviews.reviewer,
      comment: reviews.comment,
    })
    .from(correctionRequests)
    .innerJoin(reviews, eq(reviews.id, correctionRequests.reviewId))
    .innerJoin(
      contentVersions,
      and(
        eq(contentVersions.siteId, correctionRequests.siteId),
        eq(contentVersions.contentId, correctionRequests.contentId),
        eq(contentVersions.version, sql`${correctionRequests.baseVersion} + 1`),
        eq(contentVersions.createdBy, GENERATOR_ACTOR.email),
      ),
    )
    .where(
      and(
        eq(correctionRequests.siteId, siteId),
        inArray(correctionRequests.contentId, [...contentIds]),
      ),
    );
  // A devolução exige o comentário (ADR 0020).
  return rows.map((row) => ({ ...row, comment: row.comment ?? '' }));
}
