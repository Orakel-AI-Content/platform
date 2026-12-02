import { StageIdSchema } from '@orakel/generator-contract';
import type { Task } from 'graphile-worker';
import { z } from 'zod';

import { RUN_STAGE_TASK } from '../../productions/queue.ts';
import { runStage, type RunStageDeps } from '../../productions/run-stage.ts';

export { RUN_STAGE_TASK };

const PayloadSchema = z.object({
  productionId: z.number().int().positive(),
  stage: StageIdSchema,
});

/**
 * Task de etapa de produção (platform#1067): um job por etapa, na fila nomeada da produção.
 * Payload fora do formato falha o job sem tocar no banco.
 */
export function createRunStageTask(deps: RunStageDeps): Task {
  return async (payload) => {
    const parsed = PayloadSchema.safeParse(payload);
    if (!parsed.success) throw new Error('Payload do job de etapa fora do formato');
    await runStage(deps, parsed.data);
  };
}
