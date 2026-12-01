import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { sql } from 'drizzle-orm';

import { getDb, type Executor } from '../db/client.ts';
import { getEnv } from '../env.ts';
import {
  ERROR_TEST_BUILD_RUNNER_TASK,
  ERROR_TEST_WORKER_TASK,
  type ErrorTestPart,
} from '../jobs/tasks/error-test.ts';
import { probeState, readProbe, removeProbe, type ProbeClock, type ProbeJob } from './probe.ts';
import { runProcess } from './run-process.ts';

/**
 * Espera pelos dois jobs. Mais folga que a sonda do deploy: o build-runner roda dois jobs por vez
 * e pode estar no meio de um build.
 */
export const ERROR_TEST_TIMEOUT_MS = 90_000;
export const ERROR_TEST_POLL_MS = 1000;
export const ERROR_TEST_ROUTE = '/api/internal/v1/error-test';

/** O que o comando conseguiu provocar em cada parte. */
export type ErrorTestResult = { part: ErrorTestPart; ok: boolean; detail: string };

/** Resposta da rota do web, ou o motivo de não a ter alcançado. */
export type WebCall = { status: number } | { error: string };

export type ErrorTestDeps = {
  enqueue: (task: string, jobKey: string) => Promise<string>;
  read: (id: string) => Promise<ProbeJob | undefined>;
  remove: (jobKey: string) => Promise<void>;
  callWeb: () => Promise<WebCall>;
};

const JOB_PARTS = [
  { part: 'worker', task: ERROR_TEST_WORKER_TASK, process: 'backoffice-worker' },
  { part: 'build-runner', task: ERROR_TEST_BUILD_RUNNER_TASK, process: 'build-runner' },
] as const;

/** Enfileira o erro de teste numa tentativa só, com a chave da rodada, e devolve o id do job. */
export async function enqueueErrorTest(
  db: Executor,
  task: string,
  jobKey: string,
): Promise<string> {
  const { rows } = await db.execute<{ id: string }>(sql`
    select id::text as id from graphile_worker.add_job(
      identifier => ${task},
      payload => '{}'::json,
      max_attempts => 1,
      job_key => ${jobKey}
    )`);
  const [row] = rows;
  if (row === undefined) throw new Error(`graphile_worker.add_job não devolveu o job ${task}`);
  return row.id;
}

/** O web lança o erro de teste e responde 500; qualquer outra resposta é falha do comando. */
export function webResult(call: WebCall): ErrorTestResult {
  if ('error' in call) {
    return { part: 'web', ok: false, detail: `rota não alcançada: ${call.error}` };
  }
  if (call.status === 500) {
    return { part: 'web', ok: true, detail: 'a rota lançou o erro de teste (HTTP 500)' };
  }
  const reason = call.status === 401 ? 'token recusado' : 'resposta inesperada';
  return { part: 'web', ok: false, detail: `${reason} (HTTP ${String(call.status)})` };
}

/**
 * Provoca o erro de teste nas três partes: enfileira um job de uma tentativa no backoffice-worker
 * e outro no build-runner, chama a rota do web e espera cada job falhar até o prazo. No fim tira
 * os dois jobs da fila, falhos ou não, para não sobrar job. Devolve uma linha por parte.
 */
export async function runErrorTest(
  deps: ErrorTestDeps,
  clock: ProbeClock,
  { timeoutMs = ERROR_TEST_TIMEOUT_MS, pollMs = ERROR_TEST_POLL_MS } = {},
): Promise<ErrorTestResult[]> {
  const round = randomUUID();
  const jobs = JOB_PARTS.map((job) => ({ ...job, jobKey: `${job.task}:${round}`, id: '' }));
  const deadline = clock.now() + timeoutMs;
  const done = new Map<ErrorTestPart, ErrorTestResult>();
  try {
    for (const job of jobs) job.id = await deps.enqueue(job.task, job.jobKey);
    const web = webResult(await deps.callWeb());
    for (;;) {
      for (const job of jobs) {
        if (done.has(job.part)) continue;
        const state = probeState(await deps.read(job.id));
        if (state.kind === 'failed') {
          done.set(job.part, { part: job.part, ok: true, detail: `o job falhou: ${state.error}` });
        } else if (state.kind === 'done') {
          done.set(job.part, {
            part: job.part,
            ok: false,
            detail: 'o job saiu da fila sem falhar',
          });
        }
      }
      const left = deadline - clock.now();
      if (done.size === jobs.length || left <= 0) break;
      await clock.sleep(Math.min(pollMs, left));
    }
    const seconds = Math.round(timeoutMs / 1000);
    return [
      web,
      ...jobs.map(
        (job) =>
          done.get(job.part) ?? {
            part: job.part,
            ok: false,
            detail: `o job não foi processado pelo ${job.process} em ${String(seconds)} s`,
          },
      ),
    ];
  } finally {
    for (const job of jobs) await deps.remove(job.jobKey);
  }
}

// Comando de diagnóstico (workspace#154), rodado pelo dono na VPS num `compose run` do
// backoffice-worker (docs/guides/deploy.md): provoca um erro de teste no web, no worker e no
// build-runner, para comprovar que cada um chega ao Sentry e ao Slack. Imprime uma linha por
// parte e sai com 1 se alguma não confirmou.
if (import.meta.main) {
  await runProcess('backoffice-error-test', async (logger) => {
    const { pool, db } = getDb();
    const env = getEnv();
    try {
      const results = await runErrorTest(
        {
          enqueue: (task, jobKey) => enqueueErrorTest(db, task, jobKey),
          read: (id) => readProbe(db, id),
          remove: (jobKey) => removeProbe(db, jobKey),
          callWeb: async () => {
            try {
              const response = await fetch(new URL(ERROR_TEST_ROUTE, env.GENERATOR_API_URL), {
                method: 'POST',
                headers: { authorization: `Bearer ${env.GENERATOR_TOKEN}` },
                signal: AbortSignal.timeout(10_000),
              });
              return { status: response.status };
            } catch (error) {
              return { error: error instanceof Error ? error.message : String(error) };
            }
          },
        },
        { now: Date.now, sleep },
      );
      for (const { part, ok, detail } of results) {
        if (ok) logger.info({ part }, `${part}: erro de teste disparado; ${detail}`);
        else logger.error({ part }, `${part}: erro de teste não confirmado; ${detail}`);
      }
      const failed = results.filter((result) => !result.ok).map((result) => result.part);
      if (failed.length > 0)
        throw new Error(`erro de teste não confirmado em: ${failed.join(', ')}`);
    } finally {
      await pool.end();
    }
  });
}
