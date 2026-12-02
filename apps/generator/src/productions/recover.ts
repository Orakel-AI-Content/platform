// Recuperação depois de uma queda (workspace#186, platform#1068), no padrão do
// apps/backoffice/src/domain/builds/recover.ts.
//
// Na partida: só existe um motor por ambiente e o compose para o antigo antes de subir o novo,
// então toda trava da fila do motor (`generator_worker`) presente no boot é de um processo que
// morreu no meio de um job. O Graphile só a soltaria sozinho depois de horas; aqui ela é solta na
// hora (`force_unlock_workers`) e o job volta à fila: o `runStage` retoma da etapa aberta e pula
// as concluídas. As execuções que ficaram `running` antes da partida fecham como
// `failed`/`interrupted`; as abertas depois dela (a rota de receita sobe antes da fila) não são
// tocadas. A tentativa interrompida continua contada, no job e na etapa.
//
// Periódica (cron do runner do motor): a produção `running` sem progresso além do prazo para com
// o motivo `stalled`; o job pendente dela sai sem rodar (`skipped_inactive_production`). Na mesma
// transação, a vaga liberada vai para a mais antiga em espera (admission.ts, platform#1070). Quem
// avisa cada parada no Slack, depois do commit, é a task da varredura (sweep-stalled.ts).
import { and, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { executions, productions } from '../db/schema.ts';
import type { FailureReason } from '../executions.ts';
import { QUEUE_SCHEMA } from '../jobs/runner.ts';
import { admitQueued, type AdmitOptions } from './admission.ts';

/** Motivo da execução que o processo anterior deixou aberta. */
export const INTERRUPTED_REASON = 'interrupted' satisfies FailureReason;

export type RecoveredQueue = {
  /** Ids das execuções fechadas como interrompidas. */
  executions: number[];
  /** Workers mortos cujas travas foram soltas. */
  workers: string[];
};

/**
 * Fecha as execuções `running` abertas antes de `bootAt` e solta as travas de jobs e filas do
 * schema da fila do motor, numa transação. Nunca toca o `graphile_worker` do Backoffice.
 */
export async function recoverInterruptedProductions(db: Db, bootAt: Date): Promise<RecoveredQueue> {
  return db.transaction(async (tx) => {
    const closed = await tx
      .update(executions)
      .set({
        outcome: 'failed',
        failureReason: INTERRUPTED_REASON,
        finishedAt: sql`now()`,
        durationMs: sql`greatest(0, round(extract(epoch from (now() - ${executions.startedAt})) * 1000))::int`,
      })
      .where(and(eq(executions.outcome, 'running'), lt(executions.startedAt, bootAt)))
      .returning({ id: executions.id });

    const schema = sql.identifier(QUEUE_SCHEMA);
    const { rows } = await tx.execute<{ locked_by: string }>(sql`
      select locked_by from ${schema}._private_jobs where locked_by is not null
      union
      select locked_by from ${schema}._private_job_queues where locked_by is not null
      order by locked_by`);
    const workers = rows.map((row) => row.locked_by);
    if (workers.length > 0) {
      await tx.execute(sql`select ${schema}.force_unlock_workers(${sql.param(workers)}::text[])`);
    }
    return { executions: closed.map((row) => row.id).sort((a, b) => a - b), workers };
  });
}

export type StalledSweep = {
  /** Produções paradas por prazo, com o site de cada uma, em ordem de id. */
  stopped: { productionId: number; siteId: string }[];
  /** Ids das produções em espera admitidas nas vagas liberadas. */
  admitted: number[];
};

/**
 * Para como `stopped`/`stalled` a produção `running` cujo último progresso é mais antigo que
 * `stallMinutes` e, se parou alguma, admite as em espera, numa transação.
 */
export async function stopStalledProductions(
  db: Db,
  stallMinutes: number,
  admission: AdmitOptions,
): Promise<StalledSweep> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(productions)
      .set({ state: 'stopped', stopReason: 'stalled', finishedAt: sql`now()` })
      .where(
        and(
          eq(productions.state, 'running'),
          lt(productions.progressedAt, sql`now() - make_interval(mins => ${stallMinutes}::int)`),
        ),
      )
      .returning({ productionId: productions.id, siteId: productions.siteId });
    const stopped = rows.sort((a, b) => a.productionId - b.productionId);
    const admitted = stopped.length > 0 ? await admitQueued(tx, admission) : [];
    return { stopped, admitted };
  });
}
