import type { Result } from '@orakel/content-model';
import type { ProduceArticleRequest, ProduceArticleResponse } from '@orakel/generator-contract';
import { and, asc, eq } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { briefAttachments, briefs } from '../../db/schema/index.ts';
import { requireRole, type Actor } from '../access/rbac.ts';
import { siteGenerationInputs } from '../generation/site-generation-inputs.ts';
import type { GeneratorFailure, GeneratorResult } from '../generator/client.ts';
import { resourcesFor } from '../sites/sites.ts';
import { BRIEF_COLUMNS, lockSite, waitingBrief, type Brief } from './briefs.ts';

// Disparo de uma pauta (workspace#170): o passo comum à rodada diária e ao disparo avulso. Pede
// ao motor a produção do artigo com tema, anexos, autor, perfil, instrução extra de artigo e os
// tipos de bloco que a release do site exibe (workspace#171), no pipeline configurado, e grava na pauta o id da produção, que a tira da fila. A trava do site
// fica presa durante a chamada ao motor (no máximo o prazo do cliente): dois disparos da mesma
// pauta não geram duas produções, porque o segundo espera e já encontra a pauta fora da fila.
// Recusa ou falha do motor não grava nada: a pauta segue aguardando. Não vai para o site.
// O motor recusa o pedido cujo perfil não tem as seções que o pipeline exige (platform#1305).

/** Pede ao motor a produção de um artigo; `produceArticle` com as credenciais do Backoffice. */
export type ArticleProducer = (
  request: ProduceArticleRequest,
) => Promise<GeneratorResult<ProduceArticleResponse>>;

export type DispatchOptions = {
  /** Nulo quando o motor não está configurado (sem endereço ou credencial). */
  produce: ArticleProducer | null;
  /** Pipeline de artigo do motor, lido da configuração do Backoffice. */
  pipelineId: string;
};

/**
 * Dispara a produção de uma pauta que aguarda. Rode numa transação: a trava do site vale até o
 * fim dela, e o id da produção só fica gravado no commit. Disparar exige `content.write`.
 */
export async function dispatchBrief(
  tx: Executor,
  actor: Actor,
  siteId: string,
  briefId: number,
  { produce, pipelineId }: DispatchOptions,
): Promise<Result<Brief>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;
  if (produce === null) {
    return refuse(
      'brief.generator_not_configured',
      'O motor de geração não está configurado no Backoffice',
    );
  }

  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const waiting = await waitingBrief(tx, siteId, briefId);
  if (!waiting.ok) return waiting;

  const [brief] = await tx
    .select({ topic: briefs.topic, authorId: briefs.authorId })
    .from(briefs)
    .where(and(eq(briefs.siteId, siteId), eq(briefs.id, briefId)));
  if (brief === undefined) throw new Error(`Pauta ${briefId} sumiu sob a trava do site`);
  const attachments = await tx
    .select({ value: briefAttachments.value })
    .from(briefAttachments)
    .where(eq(briefAttachments.briefId, briefId))
    .orderBy(asc(briefAttachments.id));
  const { source, ...inputs } = await siteGenerationInputs(tx, siteId, 'article');
  const { blockTypes } = await resourcesFor(tx, siteId);

  const produced = await produce({
    siteId: source.siteId,
    pipelineId,
    brief: brief.topic,
    ...(attachments.length > 0 ? { attachments: attachments.map((a) => a.value) } : {}),
    authorId: brief.authorId,
    blockTypes,
    ...inputs,
  });
  if (!produced.ok) return generatorRefusal(produced.error);

  const [row] = await tx
    .update(briefs)
    .set({ productionId: produced.value.productionId, updatedAt: new Date() })
    .where(eq(briefs.id, briefId))
    .returning(BRIEF_COLUMNS);
  if (row === undefined) throw new Error('Falha ao gravar a produção na pauta');
  return { ok: true, value: row };
}

/**
 * Motivo da recusa do motor, pelo tipo da falha; a mensagem é a do cliente. Perfil sem as seções
 * que o pipeline exige (platform#1305) segue como recusa do motor, com a mensagem que as nomeia.
 */
function generatorRefusal(error: GeneratorFailure): Result<never> {
  if (error.kind === 'missing_sections') {
    return refuse(
      'brief.generator_generator',
      `O perfil do site não tem as seções exigidas para produzir o artigo: ${error.missingSections.join(', ')}`,
    );
  }
  return refuse(`brief.generator_${error.kind}`, error.message);
}

function refuse(code: string, message: string): Result<never> {
  return { ok: false, issues: [{ code, message, path: [] }] };
}
