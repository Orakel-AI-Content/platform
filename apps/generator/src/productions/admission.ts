// Admissão das produções (workspace#186, platform#1070): o teto de artigos em produção ao mesmo
// tempo. A produção nasce `queued` e só passa a `running` por aqui, na transação de quem pede:
//
// - ao iniciar (start.ts), logo depois de gravar a produção;
// - na transação que leva uma produção a estado final (concluída em run-stage.ts; as paradas das
//   platform#1068, #1069 e #1071 chamam esta mesma função antes do commit);
// - na partida, a cada vez que a fila do motor conecta (serve.ts), para a vaga livre não esperar
//   o fim de outra produção.
//
// O limite conta produções `running`, não jobs: entre duas etapas a produção continua ocupando a
// vaga. A `concurrency` do Graphile não entra na conta. Um advisory lock transacional serializa
// as admissões: duas transações nunca veem a mesma contagem e passam juntas do limite. Ordem de
// chegada pelo `id` (identity).
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { productions } from '../db/schema.ts';
import { getPipeline } from '../pipelines/registry.ts';
import { enqueueStage, type EnqueueStage, type Transaction } from './queue.ts';

/** Chave fixa do advisory lock da admissão; só o motor a usa neste banco. */
export const ADMISSION_LOCK_KEY = 1_070_186;

export type AdmitOptions = {
  /** Máximo de produções `running` ao mesmo tempo (GENERATOR_MAX_RUNNING_PRODUCTIONS). */
  maxRunning: number;
  /** Tentativas do job de cada etapa enfileirada (PRODUCTION_STAGE_MAX_ATTEMPTS). */
  maxAttempts: number;
  /** Só para os testes; em produção, o add_job da fila do motor. */
  enqueue?: EnqueueStage;
};

/**
 * Promove as produções `queued` mais antigas até o limite e enfileira a primeira etapa de cada
 * uma, na transação `tx` (fora de transação o advisory lock não seguraria nada). Devolve os ids admitidos, em ordem de chegada.
 */
export async function admitQueued(
  tx: Transaction,
  { maxRunning, maxAttempts, enqueue = enqueueStage }: AdmitOptions,
): Promise<number[]> {
  await tx.execute(sql`select pg_advisory_xact_lock(${ADMISSION_LOCK_KEY})`);
  const [running] = await tx
    .select({ total: count() })
    .from(productions)
    .where(eq(productions.state, 'running'));
  const free = maxRunning - (running?.total ?? 0);
  if (free <= 0) return [];

  const waiting = await tx
    .select({ id: productions.id, pipeline: productions.pipeline })
    .from(productions)
    .where(eq(productions.state, 'queued'))
    .orderBy(asc(productions.id))
    .limit(free);

  const admitted: number[] = [];
  for (const candidate of waiting) {
    const found = getPipeline(candidate.pipeline);
    if (!found.ok) throw new Error(`Pipeline desconhecido: ${found.pipelineId}`);
    const [first] = found.pipeline.stages;
    if (first === undefined) throw new Error(`Pipeline ${found.pipeline.id} sem etapas`);
    await tx
      .update(productions)
      .set({ state: 'running', progressedAt: sql`now()` })
      .where(and(eq(productions.id, candidate.id), eq(productions.state, 'queued')));
    await enqueue(tx, { productionId: candidate.id, stage: first.id }, { maxAttempts });
    admitted.push(candidate.id);
  }
  return admitted;
}
