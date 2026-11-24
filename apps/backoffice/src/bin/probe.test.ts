import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import type { Executor } from '../db/client.ts';
import {
  enqueueProbe,
  PROBE_TIMEOUT_MS,
  probeState,
  readProbe,
  removeProbe,
  runProbe,
  type ProbeClock,
  type ProbeJob,
  type ProbeQueue,
} from './probe.ts';

const pending: ProbeJob = { attempts: 0, maxAttempts: 1, lastError: null };

function fakeClock(): ProbeClock & { elapsed: () => number } {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
    elapsed: () => t,
  };
}

function fakeQueue(reads: (ProbeJob | undefined)[]): ProbeQueue & { removed: string[] } {
  const removed: string[] = [];
  let i = 0;
  return {
    enqueue: () => Promise.resolve('42'),
    read: () => Promise.resolve(i < reads.length ? reads[i++] : reads.at(-1)),
    remove: (jobKey) => {
      removed.push(jobKey);
      return Promise.resolve();
    },
    removed,
  };
}

function fakeDb(rows: unknown[] = []) {
  const execute = vi.fn<(query: SQL) => Promise<{ rows: unknown[] }>>(() =>
    Promise.resolve({ rows }),
  );
  const sqlOf = (call = 0) => new PgDialect().sqlToQuery(execute.mock.calls[call]?.[0] as SQL);
  return { db: { execute } as unknown as Executor, sqlOf };
}

describe('probeState', () => {
  it('job ausente é sonda concluída: o Graphile Worker apaga o job que conclui', () => {
    expect(probeState(undefined)).toEqual({ kind: 'done' });
  });

  it('job na fila ou rodando ainda espera', () => {
    expect(probeState(pending)).toEqual({ kind: 'pending' });
    expect(probeState({ attempts: 1, maxAttempts: 1, lastError: null })).toEqual({
      kind: 'pending',
    });
  });

  it('erro com as tentativas esgotadas é falha da task', () => {
    expect(probeState({ attempts: 1, maxAttempts: 1, lastError: 'quebrou' })).toEqual({
      kind: 'failed',
      error: 'quebrou',
    });
  });
});

describe('runProbe', () => {
  it('conclui assim que o job some da fila, sem tirar nada dela', async () => {
    const queue = fakeQueue([pending, pending, undefined]);
    const clock = fakeClock();

    await expect(runProbe(queue, clock)).resolves.toBeUndefined();
    expect(clock.elapsed()).toBe(2000);
    expect(queue.removed).toEqual([]);
  });

  it('sem worker, vence o prazo, tira a sonda da fila e diz que ela não foi processada', async () => {
    const queue = fakeQueue([pending]);
    const clock = fakeClock();

    await expect(runProbe(queue, clock)).rejects.toThrow(
      'a sonda não foi processada pelo backoffice-worker em 55 s',
    );
    expect(clock.elapsed()).toBe(PROBE_TIMEOUT_MS);
    expect(PROBE_TIMEOUT_MS).toBeLessThan(60_000);
    expect(queue.removed).toHaveLength(1);
    expect(queue.removed[0]).toMatch(/^deploy-probe:[0-9a-f-]{36}$/);
  });

  it('task falhando encerra já, com o last_error do job, e tira a sonda da fila', async () => {
    const queue = fakeQueue([pending, { attempts: 1, maxAttempts: 1, lastError: 'quebrou' }]);

    await expect(runProbe(queue, fakeClock())).rejects.toThrow('a task de sonda falhou: quebrou');
    expect(queue.removed).toHaveLength(1);
  });
});

describe('SQL da sonda', () => {
  it('enfileira a task deploy-probe numa tentativa só, com a chave da rodada', async () => {
    const { db, sqlOf } = fakeDb([{ id: '7' }]);

    await expect(enqueueProbe(db, 'deploy-probe:abc')).resolves.toBe('7');
    const query = sqlOf();
    expect(query.sql).toContain('graphile_worker.add_job');
    expect(query.sql).toContain('max_attempts => 1');
    expect(query.params).toEqual(['deploy-probe', 'deploy-probe:abc']);
  });

  it('lê o job pelo id na view graphile_worker.jobs', async () => {
    const { db, sqlOf } = fakeDb([{ attempts: 1, max_attempts: 1, last_error: 'x' }]);

    await expect(readProbe(db, '7')).resolves.toEqual({
      attempts: 1,
      maxAttempts: 1,
      lastError: 'x',
    });
    expect(sqlOf().sql).toContain('from graphile_worker.jobs where id =');
    expect(await readProbe(fakeDb([]).db, '7')).toBeUndefined();
  });

  it('remove a sonda pela chave', async () => {
    const { db, sqlOf } = fakeDb();

    await removeProbe(db, 'deploy-probe:abc');
    expect(sqlOf().sql).toContain('graphile_worker.remove_job');
    expect(sqlOf().params).toEqual(['deploy-probe:abc']);
  });
});
