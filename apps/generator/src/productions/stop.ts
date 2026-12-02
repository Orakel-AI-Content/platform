// Parar a produção cuja etapa esgotou as tentativas (workspace#186, platform#1069).
//
// O limite é o `max_attempts` do job da etapa (src/productions/queue.ts): quem conta é a fila, não
// o motor. Quando a última tentativa falha, o Graphile emite `job:failed` (a tentativa que ainda
// será repetida não chega lá; o mesmo ponto do reportJobFailures do Backoffice). O handler grava a
// produção como `stopped` / `attempts_exhausted`. A etapa em que ela parou é a linha de
// `production_steps` com início e sem fim, que o run-stage deixou aberta; e nada mais é
// enfileirado, porque o job falhou antes da transação que enfileira a seguinte.
//
// Na mesma transação da parada, a vaga liberada admite a produção em espera mais antiga
// (admission.ts, platform#1070).
//
// Só a produção ainda `running` para: outra parada ou a conclusão não são sobrescritas. Erro do
// banco aqui vira log, nunca derruba o runner. Se o processo cair entre o evento e o UPDATE, a
// produção fica sem progresso e é a varredura da platform#1068 que a encerra.
import { and, eq, sql } from 'drizzle-orm';
import type { Job, WorkerEvents } from 'graphile-worker';
import type { Logger } from 'pino';
import { z } from 'zod';

import type { Db } from '../db/client.ts';
import { productions } from '../db/schema.ts';
import { admitQueued, type AdmitOptions } from './admission.ts';
import { RUN_STAGE_TASK } from './queue.ts';

const PayloadSchema = z.object({ productionId: z.number().int().positive(), stage: z.string() });

/**
 * Grava a parada por tentativas esgotadas e admite quem espera pela vaga, na mesma transação;
 * `false` se a produção já não estava em curso (e aí ninguém é admitido).
 */
export async function stopExhaustedProduction(
  db: Db,
  productionId: number,
  admit: AdmitOptions,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const stopped = await tx
      .update(productions)
      .set({ state: 'stopped', stopReason: 'attempts_exhausted', finishedAt: sql`now()` })
      .where(and(eq(productions.id, productionId), eq(productions.state, 'running')))
      .returning({ id: productions.id });
    if (stopped.length === 0) return false;
    await admitQueued(tx, admit);
    return true;
  });
}

/** O job de etapa que falhou de vez, ou `undefined` para qualquer outro. */
function exhaustedStage(job: Job): z.infer<typeof PayloadSchema> | undefined {
  if (job.task_identifier !== RUN_STAGE_TASK || job.attempts < job.max_attempts) return undefined;
  const parsed = PayloadSchema.safeParse(job.payload);
  return parsed.success ? parsed.data : undefined;
}

/** Escuta a falha definitiva dos jobs de etapa e para a produção de cada um. */
export function stopProductionsOnExhaustion(
  events: WorkerEvents,
  { db, logger, admit }: { db: Db; logger: Logger; admit: AdmitOptions },
): void {
  events.on('job:failed', ({ job, error }) => {
    const stage = exhaustedStage(job);
    if (stage === undefined) return;
    const context = { ...stage, attempts: job.attempts, maxAttempts: job.max_attempts };
    stopExhaustedProduction(db, stage.productionId, admit).then(
      (stopped) => {
        if (stopped) {
          logger.warn({ ...context, err: error }, 'etapa esgotou as tentativas; produção parada');
        } else {
          logger.info(
            context,
            'etapa esgotou as tentativas, mas a produção já não estava em curso',
          );
        }
      },
      (failure: unknown) => {
        logger.error(
          { ...context, err: failure },
          'não foi possível parar a produção que esgotou as tentativas',
        );
      },
    );
  });
}
