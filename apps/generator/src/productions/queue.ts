// Enfileiramento das etapas de uma produção na fila do motor (`generator_worker`). Sempre na
// transação de quem pede: a produção nasce com a primeira etapa já na fila, e a etapa concluída
// grava o resultado junto com o job da seguinte — ou as duas coisas, ou nenhuma.
//
// Uma fila nomeada por produção (`production:<id>`): o Graphile roda um job por vez em cada
// fila, então as etapas de uma produção nunca correm juntas. `job_key` por produção e etapa:
// pedir a mesma etapa de novo antes de o job rodar não cria um segundo job. `max_attempts` é o
// limite de tentativas da etapa (PRODUCTION_STAGE_MAX_ATTEMPTS, platform#1069): o Graphile repete
// o job com o backoff dele e, esgotado, emite `job:failed` (src/productions/stop.ts).
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { QUEUE_SCHEMA } from '../jobs/runner.ts';

/** Task da fila que executa uma etapa de produção. */
export const RUN_STAGE_TASK = 'run-stage';

/** Payload do job de etapa. */
export type RunStagePayload = { productionId: number; stage: string };

/** Uma transação em curso. */
export type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];

/** O banco ou a transação em curso. */
export type Executor = Db | Transaction;

export function productionQueue(productionId: number): string {
  return `production:${String(productionId)}`;
}

/** Opções do job de etapa. */
export type EnqueueStageOptions = {
  /** Tentativas do job, a primeira inclusa. */
  maxAttempts: number;
};

/** Enfileira a etapa `stage` da produção, na transação de quem pede. */
export type EnqueueStage = (
  tx: Executor,
  payload: RunStagePayload,
  options: EnqueueStageOptions,
) => Promise<void>;

export const enqueueStage: EnqueueStage = async (tx, payload, { maxAttempts }) => {
  const queue = productionQueue(payload.productionId);
  await tx.execute(sql`
    select ${sql.identifier(QUEUE_SCHEMA)}.add_job(
      identifier => ${RUN_STAGE_TASK},
      payload => ${JSON.stringify(payload)}::json,
      queue_name => ${queue},
      job_key => ${`${queue}:${payload.stage}`},
      max_attempts => ${maxAttempts}::int
    )`);
};
