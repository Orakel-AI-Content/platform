// Iniciar uma produção (workspace#186, platform#1067): resolve o pipeline pelo id do pedido, grava
// a produção em espera (`queued`) e a admite (admission.ts), na mesma transação: com vaga, ela
// passa a `running` com a primeira etapa na fila; sem vaga, espera o fim de outra. Pipeline
// desconhecido é recusado antes de tocar no banco, e também o pedido cujo perfil não tem as
// seções que o pipeline exige (platform#1305): a produção pararia na primeira etapa que as
// confere, sem dizer qual falta. O pedido chega já validado pelo contrato (a rota é da
// platform#1072).
import type { ProduceArticleRequest, ProfileSectionId } from '@orakel/generator-contract';
import type { Db } from '../db/client.ts';
import { productions } from '../db/schema.ts';
import { getPipeline } from '../pipelines/registry.ts';
import { sectionText } from '../recipes/recipe.ts';
import { admitQueued } from './admission.ts';
import { enqueueStage, type EnqueueStage } from './queue.ts';

export type StartProductionResult =
  | { ok: true; productionId: string }
  | { ok: false; code: 'unknown_pipeline'; pipelineId: string }
  | { ok: false; code: 'missing_profile_sections'; missingSections: ProfileSectionId[] };

export async function startProduction(
  db: Db,
  request: ProduceArticleRequest,
  {
    maxRunning,
    maxAttempts,
    enqueue = enqueueStage,
  }: {
    /** Máximo de produções `running` (GENERATOR_MAX_RUNNING_PRODUCTIONS). */
    maxRunning: number;
    /** Tentativas de cada etapa (PRODUCTION_STAGE_MAX_ATTEMPTS). */
    maxAttempts: number;
    enqueue?: EnqueueStage;
  },
): Promise<StartProductionResult> {
  const found = getPipeline(request.pipelineId);
  if (!found.ok) return { ok: false, code: 'unknown_pipeline', pipelineId: found.pipelineId };
  const missing = (found.pipeline.requiredSections ?? []).filter(
    (id) => sectionText(request.profile, id) === '',
  );
  if (missing.length > 0) {
    return { ok: false, code: 'missing_profile_sections', missingSections: missing };
  }

  const productionId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(productions)
      .values({
        siteId: request.siteId,
        pipeline: found.pipeline.id,
        request,
        state: 'queued',
      })
      .returning({ id: productions.id });
    if (row === undefined) throw new Error('INSERT da produção não devolveu o id');
    await admitQueued(tx, { maxRunning, maxAttempts, enqueue });
    return row.id;
  });
  return { ok: true, productionId: String(productionId) };
}
