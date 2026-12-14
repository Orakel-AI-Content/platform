import type { Result } from '@orakel/content-model';
import { and, desc, eq, sql } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { contentVersions, reviewOpinions, type GenerationStatus } from '../../db/schema/index.ts';
import { requireRole, type Actor } from '../access/rbac.ts';
import type { Opinion } from './opinion.ts';

// Resultado do parecer da revisão. Desde a workspace#188 o parecer vem só da avaliação do motor
// (workspace#172): a versão sem ela (escrita ou editada à mão, ou da geração antiga) fica
// `ausente`. O parecer só informa: nunca aprova, devolve nem impede a aprovação uma a uma.

/**
 * Resultado do parecer em uma palavra, para a fila de revisão (#774) e a elegibilidade do lote
 * (#775): `favoravel`, `com_ressalvas` ou `ausente` (a versão não tem avaliação do motor).
 */
export type OpinionOutlook = 'favoravel' | 'com_ressalvas' | 'ausente';

/**
 * Reduz o parecer ao resultado da fila; `null` é a versão sem avaliação. É favorável quando todo
 * ponto avaliado atende; `nao_avaliado` (o site sem contexto editorial) não pesa, e qualquer
 * `nao_atende` ou `inconclusivo` deixa o parecer com ressalvas.
 */
export function opinionOutlook(opinion: Opinion | null): OpinionOutlook {
  if (opinion === null) return 'ausente';
  const reserved = Object.values(opinion).some(
    (point) => point.verdict === 'nao_atende' || point.verdict === 'inconclusivo',
  );
  return reserved ? 'com_ressalvas' : 'favoravel';
}

// A lista abaixo é a última leitura de `review_opinions`: só a tela `geracao` a usa, e as duas
// saem juntas (#1311).

/** Um parecer na lista do site: o que a operação acompanha (custo, tokens, duração). */
export type ReviewOpinionSummary = {
  contentId: number;
  /** Título da versão do parecer. */
  contentTitle: string;
  version: number;
  status: GenerationStatus;
  /** Versão de origem do parecer copiado na correção sem mudança de texto; sem chamada nova. */
  copiedFromVersion: number | null;
  provider: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Em dólares; nulo com o parecer `pendente` ou o modelo fora de `LLM_PRICING`. */
  costUsd: number | null;
  durationMs: number | null;
  requestedAt: Date;
};

/**
 * Pareceres do site, do mais recente para o primeiro, como `listGenerationRuns`. Ler exige
 * site.read; o parecer, o erro e o prompt ficam de fora (o parecer aparece na revisão).
 */
export async function listReviewOpinions(
  db: Executor,
  actor: Actor,
  siteId: string,
): Promise<Result<ReviewOpinionSummary[]>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  const rows = await db
    .select({
      contentId: reviewOpinions.contentId,
      contentTitle: sql<string>`${contentVersions.data}->>'title'`,
      version: reviewOpinions.version,
      status: reviewOpinions.status,
      copiedFromVersion: reviewOpinions.copiedFromVersion,
      provider: reviewOpinions.provider,
      model: reviewOpinions.model,
      inputTokens: reviewOpinions.inputTokens,
      outputTokens: reviewOpinions.outputTokens,
      costUsd: reviewOpinions.costUsd,
      durationMs: reviewOpinions.durationMs,
      requestedAt: reviewOpinions.requestedAt,
    })
    .from(reviewOpinions)
    // A FK `review_opinions_version_fk` garante a versão (e o título, obrigatório no content-model).
    .innerJoin(
      contentVersions,
      and(
        eq(contentVersions.siteId, reviewOpinions.siteId),
        eq(contentVersions.contentId, reviewOpinions.contentId),
        eq(contentVersions.version, reviewOpinions.version),
      ),
    )
    .where(eq(reviewOpinions.siteId, siteId))
    .orderBy(
      desc(reviewOpinions.requestedAt),
      desc(reviewOpinions.contentId),
      desc(reviewOpinions.version),
    );
  return { ok: true, value: rows };
}
