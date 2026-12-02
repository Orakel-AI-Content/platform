// Fila do motor (Graphile Worker) no schema `generator_worker`: fora do `generator`, que é do
// Drizzle, e do `graphile_worker`, que é do Backoffice — o backoffice-worker nunca vê estes jobs.
// O runner roda no mesmo processo e no mesmo pool do HTTP (workspace#186, "Um processo só").
//
// O run() do Graphile conecta (e migra a fila) ao começar. Para o boot não depender do Postgres,
// startQueueRunner tenta em segundo plano e, se falhar ou o runner cair, tenta de novo depois de
// `retryMs`, até stop(). Os sinais são do serve.ts (noHandleSignals). A cada vez que a fila
// conecta, roda o `onStart` (no serve.ts, a admissão das produções em espera); a falha dele só
// vai para o log, sem derrubar a fila.
//
// `beforeFirstRun` (a recuperação depois de queda, platform#1068) roda antes do primeiro run() e
// é tentado de novo com ele enquanto falhar; depois de dar certo, não roda mais neste processo: um
// runner que cai e volta no mesmo processo não deixou trava de processo morto.
import {
  Logger as GraphileLogger,
  run,
  runMigrations,
  type Runner,
  type TaskList,
  type WorkerEvents,
} from 'graphile-worker';
import type pg from 'pg';
import type { Logger } from 'pino';

export const QUEUE_SCHEMA = 'generator_worker';
export const QUEUE_CONCURRENCY = 2;
const RETRY_MS = 5_000;

/** Logs do Graphile no pino do motor. */
export function graphileLogger(logger: Logger): GraphileLogger {
  return new GraphileLogger((scope) => (level, message, meta) => {
    const method = level === 'warning' ? 'warn' : level;
    logger[method]({ scope, ...meta }, message);
  });
}

/** Cria (ou atualiza) as tabelas da fila do motor; idempotente. */
export async function migrateQueue(pool: pg.Pool, logger: Logger): Promise<void> {
  await runMigrations({ pgPool: pool, schema: QUEUE_SCHEMA, logger: graphileLogger(logger) });
}

export interface QueueRunner {
  /** Para de pegar jobs, espera os em curso e cancela a tentativa pendente. */
  stop(): Promise<void>;
}

export interface QueueRunnerOptions {
  pool: pg.Pool;
  taskList: TaskList;
  logger: Logger;
  retryMs?: number;
  /** Roda uma vez, antes do primeiro run(); se falhar, é tentado de novo junto com ele. */
  beforeFirstRun?: () => Promise<void>;
  /** Cron embutido do Graphile (formato crontab + nome da task). */
  crontab?: string;
  /**
   * Recebe os eventos de cada runner que sobe (um novo a cada nova tentativa): a parada da
   * produção que esgotou as tentativas escuta o `job:failed` aqui.
   */
  onEvents?: (events: WorkerEvents) => void;
  /** Roda a cada vez que a fila conecta: a admissão das produções em espera (platform#1070). */
  onStart?: () => Promise<void>;
  /** Só para os testes; em produção, o run() do Graphile. */
  run?: typeof run;
}

export function startQueueRunner(options: QueueRunnerOptions): QueueRunner {
  const {
    pool,
    taskList,
    logger,
    retryMs = RETRY_MS,
    onEvents,
    run: start = run,
    onStart,
  } = options;
  const { beforeFirstRun, crontab } = options;
  let prepared = beforeFirstRun === undefined;
  let stopped = false;
  let runner: Runner | undefined;
  let timer: NodeJS.Timeout | undefined;
  let wake: (() => void) | undefined;

  const wait = () =>
    new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, retryMs);
    });

  const loop = async () => {
    while (!stopped) {
      try {
        if (!prepared) {
          await beforeFirstRun?.();
          prepared = true;
          if (stopped) return;
        }
        runner = await start({
          pgPool: pool,
          schema: QUEUE_SCHEMA,
          taskList,
          concurrency: QUEUE_CONCURRENCY,
          noHandleSignals: true,
          ...(crontab !== undefined && { crontab }),
          logger: graphileLogger(logger),
        });
        if (stopped) {
          await runner.stop();
          return;
        }
        onEvents?.(runner.events);
        logger.info({ schema: QUEUE_SCHEMA }, 'fila do motor no ar');
        if (onStart !== undefined) {
          try {
            await onStart();
          } catch (error) {
            logger.warn({ err: error }, 'falha ao rodar a partida da fila do motor');
          }
        }
        await runner.promise;
        if (stopped) return;
        logger.error('a fila do motor parou sozinha; nova tentativa');
      } catch (error) {
        if (stopped) return;
        logger.warn(
          { err: error, retryMs },
          'fila do motor indisponível; nova tentativa em segundo plano',
        );
      }
      runner = undefined;
      if (!stopped) await wait();
    }
  };
  const done = loop();

  return {
    async stop() {
      if (stopped) return done;
      stopped = true;
      clearTimeout(timer);
      wake?.();
      await runner?.stop();
      await done;
    },
  };
}
