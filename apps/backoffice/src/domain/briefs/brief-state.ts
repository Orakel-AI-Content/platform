import type { Result } from '@orakel/content-model';
import type { ProductionProgress, ProductionStopReason } from '@orakel/generator-contract';
import { and, eq, isNull } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { briefs } from '../../db/schema/index.ts';
import type { Actor } from '../access/rbac.ts';
import type { GeneratorResult } from '../generator/client.ts';
import { listBriefs, type Brief } from './briefs.ts';

// Situação de cada pauta da fila (workspace#169, R4). Sem produção, aguarda; descartada vence o
// resto; com desfecho gravado, a situação sai dele. Só a pauta com produção e sem desfecho tem o
// andamento perguntado ao motor (`getProductionProgress`): em espera ou em curso, está em
// produção; concluída ou parada, o desfecho, o motivo e o conteúdo entregue são gravados, e a
// leitura seguinte não pergunta mais. Motor fora do ar, não configurado ou sem a produção: a
// pauta fica em produção, sem gravar nada, e a fila avisa que o andamento não pôde ser lido.
// A pauta em produção leva o andamento lido (workspace#174, R1): as etapas do pipeline, na ordem
// do motor, as concluídas e a atual, para a fila mostrar em que etapa o artigo está.
// A página da pauta lê o andamento de uma pauta só (`readBriefProgress`), sempre no motor.

export type BriefState = 'aguardando' | 'em_producao' | 'entregue' | 'parada' | 'descartada';

/**
 * Andamento de uma produção em curso, como o motor informou: `stages` dá a ordem e o total;
 * `currentStage` nulo é a produção que ainda espera vaga no motor.
 */
export type BriefProgress = {
  stages: string[];
  completedStages: string[];
  currentStage: string | null;
};

export type BriefSituation =
  | { state: 'aguardando' | 'descartada' }
  /** O andamento lido no motor; nulo com o motor fora do ar, não configurado ou sem a produção. */
  | { state: 'em_producao'; progress: BriefProgress | null }
  /** O conteúdo entregue à revisão; nulo se o motor concluiu sem informá-lo. */
  | { state: 'entregue'; contentId: number | null }
  | { state: 'parada'; stopReason: ProductionStopReason };

/** Lê o andamento de uma produção no motor. */
export type ProgressReader = (productionId: string) => Promise<GeneratorResult<ProductionProgress>>;

export type BriefWithSituation = Brief & { situation: BriefSituation };

export type BriefQueue = {
  briefs: BriefWithSituation[];
  /** Alguma pauta em produção ficou sem o andamento lido no motor. */
  progressUnavailable: boolean;
};

/** A situação que as colunas gravadas já decidem; nulo quando só o motor sabe. */
export function storedSituation(
  brief: Pick<Brief, 'productionId' | 'outcome' | 'stopReason' | 'contentId' | 'discardedAt'>,
): BriefSituation | null {
  if (brief.discardedAt !== null) return { state: 'descartada' };
  if (brief.productionId === null) return { state: 'aguardando' };
  if (brief.outcome === 'completed') return { state: 'entregue', contentId: brief.contentId };
  if (brief.outcome === 'stopped' && brief.stopReason !== null) {
    return { state: 'parada', stopReason: brief.stopReason };
  }
  return null;
}

/**
 * Pautas do site, na ordem da fila, com a situação de cada uma. `readProgress` nulo (motor não
 * configurado) conta como motor fora do ar. Ver exige `site.read`, como `listBriefs`; gravar o
 * desfecho lido não pede mais nada, porque só registra o que o motor já decidiu.
 */
export async function listBriefQueue(
  db: Executor,
  actor: Actor,
  siteId: string,
  readProgress: ProgressReader | null,
): Promise<Result<BriefQueue>> {
  const listed = await listBriefs(db, actor, siteId);
  if (!listed.ok) return listed;

  let progressUnavailable = false;
  const resolved = await Promise.all(
    listed.value.map(async (brief): Promise<BriefWithSituation> => {
      const stored = storedSituation(brief);
      if (stored !== null) return { ...brief, situation: stored };
      const productionId = brief.productionId as string;
      const progress = readProgress === null ? null : await readProgress(productionId);
      if (progress === null || !progress.ok) {
        progressUnavailable = true;
        return { ...brief, situation: { state: 'em_producao', progress: null } };
      }
      return settle(db, brief, progress.value);
    }),
  );
  return { ok: true, value: { briefs: resolved, progressUnavailable } };
}

/** O que a página da pauta mostra no cartão "Andamento". */
export type BriefProgressReading = {
  situation: BriefSituation;
  /** O andamento como o motor informou; nulo com o motor fora do ar, não configurado ou sem a produção. */
  progress: ProductionProgress | null;
};

/**
 * Andamento de uma pauta só, para a página dela (workspace#174, R1 e R3); nulo quando a pauta não
 * tem produção. Diferente da fila, pergunta ao motor mesmo com o desfecho gravado: as etapas e a
 * etapa da parada não ficam no Backoffice. Se a pauta ainda não tinha desfecho e o motor informa
 * o final, grava como a fila. Sem resposta do motor, vale a situação gravada, sem gravar nada.
 * Quem chama já leu a pauta com `site.read` (`listBriefs`).
 */
export async function readBriefProgress(
  db: Executor,
  brief: Brief,
  readProgress: ProgressReader | null,
): Promise<BriefProgressReading | null> {
  if (brief.productionId === null) return null;
  const stored = storedSituation(brief);
  const read = readProgress === null ? null : await readProgress(brief.productionId);
  if (read === null || !read.ok) {
    return { situation: stored ?? { state: 'em_producao', progress: null }, progress: null };
  }
  const situation = stored ?? (await settle(db, brief, read.value)).situation;
  return { situation, progress: read.value };
}

/** Situação do andamento lido; o final fica gravado na pauta. */
async function settle(
  db: Executor,
  brief: Brief,
  progress: ProductionProgress,
): Promise<BriefWithSituation> {
  if (progress.status === 'queued' || progress.status === 'running') {
    const { stages, completedStages, currentStage } = progress;
    return {
      ...brief,
      situation: { state: 'em_producao', progress: { stages, completedStages, currentStage } },
    };
  }
  const final =
    progress.status === 'completed'
      ? { outcome: 'completed' as const, stopReason: null, contentId: progress.contentId }
      : {
          outcome: 'stopped' as const,
          stopReason: progress.stopReason,
          contentId: progress.contentId,
        };
  // Só grava se ninguém gravou antes: duas leituras ao mesmo tempo chegam ao mesmo desfecho.
  await db
    .update(briefs)
    .set({ ...final, updatedAt: new Date() })
    .where(and(eq(briefs.id, brief.id), isNull(briefs.outcome)));
  const stored = { ...brief, ...final };
  return {
    ...stored,
    situation: storedSituation(stored) ?? { state: 'em_producao', progress: null },
  };
}
