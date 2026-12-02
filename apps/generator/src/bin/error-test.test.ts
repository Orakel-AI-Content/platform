import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { ERROR_TEST_TASK } from '../jobs/tasks/error-test.ts';
import { errorTest, runErrorTest, type ErrorTestJob, type ErrorTestQueue } from './error-test.ts';

/** Fila falsa: devolve as leituras na ordem e guarda as chaves enfileiradas e removidas. */
function fakeQueue(reads: (ErrorTestJob | undefined)[]) {
  const enqueued: string[] = [];
  const removed: string[] = [];
  const queue: ErrorTestQueue = {
    enqueue: (jobKey) => {
      enqueued.push(jobKey);
      return Promise.resolve('7');
    },
    read: () => Promise.resolve(reads.length > 1 ? reads.shift() : reads[0]),
    remove: (jobKey) => {
      removed.push(jobKey);
      return Promise.resolve();
    },
  };
  return { queue, enqueued, removed };
}

/** Relógio falso: cada espera avança o tempo, sem esperar de verdade. */
function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  };
}

const pending: ErrorTestJob = { attempts: 0, maxAttempts: 1, lastError: null };
const failed: ErrorTestJob = { attempts: 1, maxAttempts: 1, lastError: 'Erro de teste' };

describe('runErrorTest', () => {
  it('confirma quando o job falha no prazo e o tira da fila', async () => {
    const { queue, enqueued, removed } = fakeQueue([pending, pending, failed]);

    const result = await runErrorTest(queue, fakeClock(), { timeoutMs: 10_000, pollMs: 1000 });

    expect(result).toEqual({ ok: true, detail: 'o job falhou: Erro de teste' });
    expect(enqueued[0]).toMatch(new RegExp(`^${ERROR_TEST_TASK}:`));
    expect(removed).toEqual(enqueued);
  });

  it('não confirma quando o job sai da fila sem falhar, e o tira da fila', async () => {
    const { queue, enqueued, removed } = fakeQueue([pending, undefined]);

    const result = await runErrorTest(queue, fakeClock(), { timeoutMs: 10_000, pollMs: 1000 });

    expect(result).toEqual({ ok: false, detail: 'o job saiu da fila sem falhar' });
    expect(removed).toEqual(enqueued);
  });

  it('não confirma quando o prazo vence, e o tira da fila', async () => {
    const { queue, enqueued, removed } = fakeQueue([pending]);

    const result = await runErrorTest(queue, fakeClock(), { timeoutMs: 3000, pollMs: 1000 });

    expect(result).toEqual({ ok: false, detail: 'o job não foi processado pelo generator em 3 s' });
    expect(removed).toEqual(enqueued);
  });

  it('tira o job da fila mesmo quando a leitura falha', async () => {
    const { queue, enqueued, removed } = fakeQueue([pending]);
    queue.read = vi.fn(() => Promise.reject(new Error('banco caiu')));

    await expect(runErrorTest(queue, fakeClock())).rejects.toThrow('banco caiu');
    expect(removed).toEqual(enqueued);
  });
});

describe('errorTest', () => {
  it('sem DATABASE_URL, sai com 1 citando o nome', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });

    expect(await errorTest({}, logger)).toBe(1);
    expect(lines.join('')).toContain('DATABASE_URL');
  });

  it('com o banco fora do ar, sai com 1 sem a URL', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    const env = { DATABASE_URL: 'postgres://orakel:senha-do-banco@127.0.0.1:1/orakel' };

    expect(await errorTest(env, logger)).toBe(1);
    expect(lines.join('')).not.toContain('senha-do-banco');
  });
});
