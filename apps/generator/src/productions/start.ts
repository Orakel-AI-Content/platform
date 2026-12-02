// Iniciar uma produção (workspace#186, platform#1067): resolve o pipeline pelo id do pedido, grava
// a produção (`running`) e enfileira a primeira etapa, na mesma transação. Pipeline desconhecido
// é recusado antes de tocar no banco. O pedido chega já validado pelo contrato (a rota é da
// platform#1072); a espera por vaga (`queued`) é da platform#1070.
import type { ProduceArticleRequest } from '@orakel/generator-contract';
import type { Db } from '../db/client.ts';
import { productions } from '../db/schema.ts';
import { getPipeline } from '../pipelines/registry.ts';
import { enqueueStage, type EnqueueStage } from './queue.ts';

export type StartProductionResult =
  { ok: true; productionId: string } | { ok: false; code: 'unknown_pipeline'; pipelineId: string };

export async function startProduction(
  db: Db,
  request: ProduceArticleRequest,
  {
    maxAttempts,
    enqueue = enqueueStage,
  }: {
    /** Tentativas de cada etapa (PRODUCTION_STAGE_MAX_ATTEMPTS). */
    maxAttempts: number;
    enqueue?: EnqueueStage;
  },
): Promise<StartProductionResult> {
  const found = getPipeline(request.pipelineId);
  if (!found.ok) return { ok: false, code: 'unknown_pipeline', pipelineId: found.pipelineId };
  const [first] = found.pipeline.stages;
  if (first === undefined) throw new Error(`Pipeline ${found.pipeline.id} sem etapas`);

  const productionId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(productions)
      .values({
        siteId: request.siteId,
        pipeline: found.pipeline.id,
        request,
        state: 'running',
      })
      .returning({ id: productions.id });
    if (row === undefined) throw new Error('INSERT da produção não devolveu o id');
    await enqueue(tx, { productionId: row.id, stage: first.id }, { maxAttempts });
    return row.id;
  });
  return { ok: true, productionId: String(productionId) };
}
