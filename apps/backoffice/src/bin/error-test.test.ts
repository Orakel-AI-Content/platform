import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import type { Executor } from '../db/client.ts';
import { ERROR_TEST_BUILD_RUNNER_TASK, ERROR_TEST_WORKER_TASK } from '../jobs/tasks/error-test.ts';
import {
  ERROR_TEST_TIMEOUT_MS,
  enqueueErrorTest,
  runErrorTest,
  webResult,
  type ErrorTestDeps,
  type WebCall,
} from './error-test.ts';
import type { ProbeClock, ProbeJob } from './probe.ts';

const pending: ProbeJob = { attempts: 0, maxAttempts: 1, lastError: null };
const failed = (error: string): ProbeJob => ({ attempts: 1, maxAttempts: 1, lastError: error });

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

/** Fila falsa: cada task tem a sua sequência de leituras; a última se repete. */
function fakeDeps(
  reads: Record<string, (ProbeJob | undefined)[]>,
  web: WebCall = { status: 500 },
): ErrorTestDeps & { enqueued: string[]; removed: string[] } {
  const enqueued: string[] = [];
  const removed: string[] = [];
  const cursor = new Map<string, number>();
  return {
    enqueue: (task) => {
      enqueued.push(task);
      return Promise.resolve(task);
    },
    read: (id) => {
      const list = reads[id] ?? [undefined];
      const i = cursor.get(id) ?? 0;
      cursor.set(id, i + 1);
      return Promise.resolve(i < list.length ? list[i] : list.at(-1));
    },
    remove: (jobKey) => {
      removed.push(jobKey);
      return Promise.resolve();
    },
    callWeb: () => Promise.resolve(web),
    enqueued,
    removed,
  };
}

describe('webResult', () => {
  it('HTTP 500 é o erro de teste lançado pelo web', () => {
    expect(webResult({ status: 500 })).toMatchObject({ part: 'web', ok: true });
  });

  it.each([
    [{ status: 401 }, 'token recusado (HTTP 401)'],
    [{ status: 200 }, 'resposta inesperada (HTTP 200)'],
    [{ error: 'ECONNREFUSED' }, 'rota não alcançada: ECONNREFUSED'],
  ])('%j não confirma o web', (call, detail) => {
    expect(webResult(call)).toEqual({ part: 'web', ok: false, detail });
  });
});

describe('runErrorTest', () => {
  it('os dois jobs falham: uma linha confirmada por parte e a fila limpa', async () => {
    const deps = fakeDeps({
      [ERROR_TEST_WORKER_TASK]: [pending, failed('teste de diagnóstico (worker)')],
      [ERROR_TEST_BUILD_RUNNER_TASK]: [pending, pending, failed('teste de diagnóstico (b-r)')],
    });
    const clock = fakeClock();

    const results = await runErrorTest(deps, clock);

    expect(results.map((r) => [r.part, r.ok])).toEqual([
      ['web', true],
      ['worker', true],
      ['build-runner', true],
    ]);
    expect(results[1]?.detail).toContain('teste de diagnóstico (worker)');
    expect(deps.enqueued).toEqual([ERROR_TEST_WORKER_TASK, ERROR_TEST_BUILD_RUNNER_TASK]);
    expect(deps.removed).toHaveLength(2);
    expect(deps.removed[0]).toMatch(new RegExp(`^${ERROR_TEST_WORKER_TASK}:`));
    expect(deps.removed[1]).toMatch(new RegExp(`^${ERROR_TEST_BUILD_RUNNER_TASK}:`));
    expect(clock.elapsed()).toBe(2000);
  });

  it('job não processado no prazo: falha nomeando a parte e tira os jobs da fila', async () => {
    const deps = fakeDeps({
      [ERROR_TEST_WORKER_TASK]: [failed('teste de diagnóstico (worker)')],
      [ERROR_TEST_BUILD_RUNNER_TASK]: [pending],
    });
    const clock = fakeClock();

    const results = await runErrorTest(deps, clock);

    expect(results.find((r) => r.part === 'build-runner')).toEqual({
      part: 'build-runner',
      ok: false,
      detail: 'o job não foi processado pelo build-runner em 90 s',
    });
    expect(results.find((r) => r.part === 'worker')?.ok).toBe(true);
    expect(clock.elapsed()).toBe(ERROR_TEST_TIMEOUT_MS);
    expect(deps.removed).toHaveLength(2);
  });

  it('job que sai da fila sem falhar não confirma a parte', async () => {
    const deps = fakeDeps({
      [ERROR_TEST_WORKER_TASK]: [undefined],
      [ERROR_TEST_BUILD_RUNNER_TASK]: [failed('x')],
    });

    const results = await runErrorTest(deps, fakeClock());

    expect(results.find((r) => r.part === 'worker')).toEqual({
      part: 'worker',
      ok: false,
      detail: 'o job saiu da fila sem falhar',
    });
  });

  it('a rota recusada não impede os jobs, e o resultado do web aponta o motivo', async () => {
    const deps = fakeDeps(
      { [ERROR_TEST_WORKER_TASK]: [failed('x')], [ERROR_TEST_BUILD_RUNNER_TASK]: [failed('y')] },
      { status: 401 },
    );

    const results = await runErrorTest(deps, fakeClock());

    expect(results[0]).toEqual({ part: 'web', ok: false, detail: 'token recusado (HTTP 401)' });
    expect(results.slice(1).every((r) => r.ok)).toBe(true);
  });

  it('a fila é limpa mesmo quando a leitura lança', async () => {
    const deps = fakeDeps({});
    deps.read = () => Promise.reject(new Error('conexão caiu'));

    await expect(runErrorTest(deps, fakeClock())).rejects.toThrow('conexão caiu');
    expect(deps.removed).toHaveLength(2);
  });
});

describe('enqueueErrorTest', () => {
  it('enfileira a task numa tentativa só, com a chave da rodada', async () => {
    const execute = vi.fn<(query: SQL) => Promise<{ rows: unknown[] }>>(() =>
      Promise.resolve({ rows: [{ id: '7' }] }),
    );

    const id = await enqueueErrorTest(
      { execute } as unknown as Executor,
      ERROR_TEST_WORKER_TASK,
      'k',
    );

    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]?.[0] as SQL);
    expect(id).toBe('7');
    expect(query.sql).toContain('max_attempts => 1');
    expect(query.params).toEqual([ERROR_TEST_WORKER_TASK, 'k']);
  });
});
