// Comando de diagnóstico do motor (platform#1091): node src/bin/error-test.ts, rodado pelo dono na
// VPS num `compose run` do generator (README). Enfileira um job de uma tentativa só na fila do
// motor (`generator_worker`), que o runner do `generator` no ar pega e faz falhar; a falha
// definitiva chega ao Sentry do motor pelo `reportJobFailures`, com `part: generator`. O comando
// não fala com o Sentry: confirma só que o job falhou, e tira o job da fila no fim, falho ou não.
//
// Lê só a DATABASE_URL (DatabaseEnvSchema). Imprime uma linha de log e sai com 0 quando o job
// falhou no prazo, ou 1 (job saiu sem falhar, prazo vencido, ambiente ou banco com problema).
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { sql } from 'drizzle-orm';
import type { Logger } from 'pino';

import { createDb, createPool, type Db } from '../db/client.ts';
import { DatabaseEnvSchema } from '../env.ts';
import { QUEUE_SCHEMA } from '../jobs/runner.ts';
import { ERROR_TEST_TASK } from '../jobs/tasks/error-test.ts';
import { createLogger } from './serve.ts';

/** Espera pelo job: o motor roda dois jobs por vez e pode estar no meio de uma etapa. */
export const ERROR_TEST_TIMEOUT_MS = 90_000;
export const ERROR_TEST_POLL_MS = 1000;

/** O job como a view `jobs` da fila o mostra; ausente depois de concluído ou removido. */
export type ErrorTestJob = { attempts: number; maxAttempts: number; lastError: string | null };

export type ErrorTestQueue = {
  enqueue: (jobKey: string) => Promise<string>;
  read: (id: string) => Promise<ErrorTestJob | undefined>;
  remove: (jobKey: string) => Promise<void>;
};

export type ErrorTestClock = { now: () => number; sleep: (ms: number) => Promise<unknown> };

export type ErrorTestResult = { ok: boolean; detail: string };

/**
 * Enfileira o erro de teste e espera o motor fazê-lo falhar até o prazo: job ausente é job que
 * saiu sem falhar; erro com as tentativas esgotadas é a falha esperada. No fim tira o job da fila.
 */
export async function runErrorTest(
  queue: ErrorTestQueue,
  clock: ErrorTestClock,
  { timeoutMs = ERROR_TEST_TIMEOUT_MS, pollMs = ERROR_TEST_POLL_MS } = {},
): Promise<ErrorTestResult> {
  const jobKey = `${ERROR_TEST_TASK}:${randomUUID()}`;
  const deadline = clock.now() + timeoutMs;
  try {
    const id = await queue.enqueue(jobKey);
    for (;;) {
      const job = await queue.read(id);
      if (job === undefined) return { ok: false, detail: 'o job saiu da fila sem falhar' };
      if (job.lastError !== null && job.attempts >= job.maxAttempts) {
        return { ok: true, detail: `o job falhou: ${job.lastError}` };
      }
      const left = deadline - clock.now();
      if (left <= 0) {
        const seconds = String(Math.round(timeoutMs / 1000));
        return { ok: false, detail: `o job não foi processado pelo generator em ${seconds} s` };
      }
      await clock.sleep(Math.min(pollMs, left));
    }
  } finally {
    await queue.remove(jobKey);
  }
}

/** Fila do motor sobre o banco: `add_job`, a view `jobs` e `remove_job` do `generator_worker`. */
export function errorTestQueue(db: Db): ErrorTestQueue {
  const schema = sql.identifier(QUEUE_SCHEMA);
  return {
    async enqueue(jobKey) {
      const { rows } = await db.execute<{ id: string }>(sql`
        select id::text as id from ${schema}.add_job(
          identifier => ${ERROR_TEST_TASK},
          payload => '{}'::json,
          max_attempts => 1,
          job_key => ${jobKey}
        )`);
      const [row] = rows;
      if (row === undefined) throw new Error('add_job não devolveu o job do erro de teste');
      return row.id;
    },
    async read(id) {
      const { rows } = await db.execute<{
        attempts: number;
        max_attempts: number;
        last_error: string | null;
      }>(sql`
        select attempts, max_attempts, last_error from ${schema}.jobs where id = ${id}::bigint`);
      const [row] = rows;
      return row === undefined
        ? undefined
        : { attempts: row.attempts, maxAttempts: row.max_attempts, lastError: row.last_error };
    },
    async remove(jobKey) {
      await db.execute(sql`select ${schema}.remove_job(${jobKey})`);
    },
  };
}

export async function errorTest(
  env: NodeJS.ProcessEnv = process.env,
  logger: Logger = createLogger(),
): Promise<number> {
  const parsed = DatabaseEnvSchema.safeParse(env);
  if (!parsed.success) {
    // Só o caminho e a mensagem: `issue.input` traria a URL, com a senha.
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    logger.fatal(`Variáveis do motor inválidas — ${problems.join('; ')}`);
    return 1;
  }
  const pool = createPool(parsed.data.DATABASE_URL, logger);
  try {
    const result = await runErrorTest(errorTestQueue(createDb(pool)), { now: Date.now, sleep });
    if (result.ok) {
      logger.info(`generator: erro de teste disparado; ${result.detail}`);
      return 0;
    }
    logger.error(`generator: erro de teste não confirmado; ${result.detail}`);
    return 1;
  } catch (error) {
    logger.fatal({ err: error }, 'falha ao provocar o erro de teste do motor');
    return 1;
  } finally {
    await pool.end();
  }
}

if (import.meta.main) process.exitCode = await errorTest();
