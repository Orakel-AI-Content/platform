import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { sql } from 'drizzle-orm';

import { getDb, type Executor } from '../db/client.ts';
import { DEPLOY_PROBE_TASK } from '../jobs/tasks/deploy-probe.ts';
import { runProcess } from './run-process.ts';

/**
 * Espera pela sonda. Fica abaixo dos 60 s do deploy (workspace#132) para que a partida do
 * processo e a última consulta caibam no mesmo teto.
 */
export const PROBE_TIMEOUT_MS = 55_000;
export const PROBE_POLL_MS = 1000;

/** O job da sonda como a view `graphile_worker.jobs` o mostra; ausente depois de concluído. */
export type ProbeJob = { attempts: number; maxAttempts: number; lastError: string | null };

export type ProbeState = { kind: 'done' } | { kind: 'pending' } | { kind: 'failed'; error: string };

/**
 * Situação da sonda pela leitura do job: o Graphile Worker apaga o job que conclui, então a linha
 * ausente é sucesso; erro com as tentativas esgotadas é falha da task; o resto ainda espera.
 */
export function probeState(job: ProbeJob | undefined): ProbeState {
  if (job === undefined) return { kind: 'done' };
  if (job.lastError !== null && job.attempts >= job.maxAttempts) {
    return { kind: 'failed', error: job.lastError };
  }
  return { kind: 'pending' };
}

/** Enfileira a sonda numa tentativa só, com a chave da rodada, e devolve o id do job. */
export async function enqueueProbe(db: Executor, jobKey: string): Promise<string> {
  const { rows } = await db.execute<{ id: string }>(sql`
    select id::text as id from graphile_worker.add_job(
      identifier => ${DEPLOY_PROBE_TASK},
      payload => '{}'::json,
      max_attempts => 1,
      job_key => ${jobKey}
    )`);
  const [row] = rows;
  if (row === undefined) throw new Error('graphile_worker.add_job não devolveu o job da sonda');
  return row.id;
}

export async function readProbe(db: Executor, id: string): Promise<ProbeJob | undefined> {
  const { rows } = await db.execute<{
    attempts: number;
    max_attempts: number;
    last_error: string | null;
  }>(sql`
    select attempts, max_attempts, last_error from graphile_worker.jobs where id = ${id}::bigint`);
  const [row] = rows;
  return row === undefined
    ? undefined
    : { attempts: row.attempts, maxAttempts: row.max_attempts, lastError: row.last_error };
}

/** Tira a sonda da fila pela chave; job já travado por um worker não é apagado, só não repete. */
export async function removeProbe(db: Executor, jobKey: string): Promise<void> {
  await db.execute(sql`select graphile_worker.remove_job(${jobKey})`);
}

export type ProbeQueue = {
  enqueue: (jobKey: string) => Promise<string>;
  read: (id: string) => Promise<ProbeJob | undefined>;
  remove: (jobKey: string) => Promise<void>;
};

export type ProbeClock = { now: () => number; sleep: (ms: number) => Promise<unknown> };

/**
 * Enfileira a sonda e espera o backoffice-worker concluí-la até o prazo. Lança com o motivo quando
 * a task falha ou o prazo vence, e nos dois casos tira a sonda da fila antes, para não sobrar job.
 */
export async function runProbe(
  queue: ProbeQueue,
  clock: ProbeClock,
  { timeoutMs = PROBE_TIMEOUT_MS, pollMs = PROBE_POLL_MS } = {},
): Promise<void> {
  const jobKey = `${DEPLOY_PROBE_TASK}:${randomUUID()}`;
  const deadline = clock.now() + timeoutMs;
  const id = await queue.enqueue(jobKey);
  for (;;) {
    const state = probeState(await queue.read(id));
    if (state.kind === 'done') return;
    if (state.kind === 'failed') {
      await queue.remove(jobKey);
      throw new Error(`a task de sonda falhou: ${state.error}`);
    }
    const left = deadline - clock.now();
    if (left <= 0) {
      await queue.remove(jobKey);
      throw new Error(
        `a sonda não foi processada pelo backoffice-worker em ${Math.round(timeoutMs / 1000)} s`,
      );
    }
    await clock.sleep(Math.min(pollMs, left));
  }
}

// Sonda do processamento em segundo plano (workspace#132): o deploy.sh roda `node src/bin/probe.ts`
// depois da troca. Sai com 0 quando o backoffice-worker conclui a task `deploy-probe`, e com 1 e o
// motivo quando a task falha ou nenhum worker a pega no prazo.
if (import.meta.main) {
  await runProcess('backoffice-probe', async (logger) => {
    const { pool, db } = getDb();
    try {
      await runProbe(
        {
          enqueue: (jobKey) => enqueueProbe(db, jobKey),
          read: (id) => readProbe(db, id),
          remove: (jobKey) => removeProbe(db, jobKey),
        },
        { now: Date.now, sleep },
      );
      logger.info('sonda processada pelo backoffice-worker');
    } finally {
      await pool.end();
    }
  });
}
