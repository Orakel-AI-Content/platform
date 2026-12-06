import type { Task } from 'graphile-worker';

import type { Db } from '../../db/client.ts';
import { SYSTEM_ACTOR } from '../../domain/access/rbac.ts';
import type { DispatchOptions } from '../../domain/briefs/dispatch.ts';
import {
  requestCorrection,
  type RequestCorrectionPayload,
} from '../../domain/reviews/correction-requests.ts';

export type RequestCorrectionTaskDeps = {
  db: Db;
  /** O motor do disparo de pautas (nulo sem endereço ou credencial); o pipeline é o `correction`. */
  briefDispatch: Pick<DispatchOptions, 'produce'>;
};

/**
 * Pede ao motor a correção de uma devolução (workspace#172, R4), enfileirado por `returnVersion`
 * numa tentativa só. A decisão e a gravação ficam no domínio; aqui só o registro. Motor fora do
 * ar ou não configurado fica gravado no pedido, com aviso no log, sem falhar o job: não há nova
 * tentativa, e o artigo continua devolvido. Só o pedido inexistente faz o job falhar.
 */
export function createRequestCorrectionTask(deps: RequestCorrectionTaskDeps): Task {
  return async (payload, helpers) => {
    const { requestId } = payload as RequestCorrectionPayload;
    const result = await requestCorrection(
      deps.db,
      SYSTEM_ACTOR,
      requestId,
      deps.briefDispatch.produce,
    );
    if (!result.ok) {
      throw new Error(result.issues.map((issue) => issue.message).join('; '));
    }
    const outcome = result.value;
    if (outcome.status === 'requested') {
      helpers.logger.info(
        `correção ${String(requestId)} pedida ao motor: produção ${outcome.productionId}`,
      );
    } else if (outcome.status === 'failed') {
      helpers.logger.warn(`correção ${String(requestId)} não pedida: ${outcome.failure}`);
    } else {
      helpers.logger.info(`correção ${String(requestId)} já tinha desfecho: nada a fazer`);
    }
  };
}
