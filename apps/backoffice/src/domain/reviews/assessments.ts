import type { Result } from '@orakel/content-model';
import type { ArticleAssessment } from '@orakel/generator-contract';
import { and, eq } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { reviewAssessments } from '../../db/schema/index.ts';
import { requireRole, type Actor } from '../access/rbac.ts';

// Avaliação automática por versão (workspace#172): o motor a entrega junto com o artigo e o
// Backoffice a guarda como veio, já validada pelo `ArticleAssessmentSchema` do contrato. A fila,
// o lote e a tela leem daqui, sem depender do motor no ar. Só informa: nunca aprova, devolve
// nem impede a aprovação (RN-GEN-02).

/** Versão avaliada. */
export type AssessmentTarget = { siteId: string; contentId: number; version: number };

const versionIs = (target: AssessmentTarget) =>
  and(
    eq(reviewAssessments.siteId, target.siteId),
    eq(reviewAssessments.contentId, target.contentId),
    eq(reviewAssessments.version, target.version),
  );

/**
 * Grava a avaliação da versão, na transação de quem cria a versão em revisão. Sem permissão
 * própria: quem chama já passou pela de escrita do conteúdo.
 */
export async function recordAssessment(
  tx: Executor,
  target: AssessmentTarget,
  assessment: ArticleAssessment,
): Promise<void> {
  await tx.insert(reviewAssessments).values({ ...target, assessment });
}

/**
 * Avaliação da versão `to`, nascida de uma correção feita à mão na revisão: copia a de `from`,
 * marcada com `copiedFromVersion`, mesmo que o texto tenha mudado (o motor não reavalia a edição
 * à mão). Devolve se havia avaliação a herdar; sem ela, quem chama segue no caminho do parecer.
 */
export async function carryAssessment(
  tx: Executor,
  siteId: string,
  contentId: number,
  from: number,
  to: number,
): Promise<boolean> {
  const [source] = await tx
    .select({ assessment: reviewAssessments.assessment })
    .from(reviewAssessments)
    .where(versionIs({ siteId, contentId, version: from }));
  if (source === undefined) return false;
  await tx.insert(reviewAssessments).values({
    siteId,
    contentId,
    version: to,
    assessment: source.assessment,
    copiedFromVersion: from,
  });
  return true;
}

/**
 * Avaliação guardada de uma versão: a do motor e, quando herdada de uma correção feita à mão na
 * revisão, a versão de onde veio (`copiedFromVersion`; `null` na entregue pelo motor).
 */
export type StoredAssessment = { assessment: ArticleAssessment; copiedFromVersion: number | null };

/**
 * Avaliação da versão, para a revisão; `null` quando a versão não tem avaliação (escrita à mão
 * ou entregue antes dela existir). Quem edita também lê (`site.read`).
 */
export async function assessmentFor(
  db: Executor,
  actor: Actor,
  target: AssessmentTarget,
): Promise<Result<StoredAssessment | null>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;

  const [row] = await db
    .select({
      assessment: reviewAssessments.assessment,
      copiedFromVersion: reviewAssessments.copiedFromVersion,
    })
    .from(reviewAssessments)
    .where(versionIs(target));
  return { ok: true, value: row ?? null };
}
