import { EventEmitter } from 'node:events';

import type { Runner, RunnerOptions } from 'graphile-worker';
import type pg from 'pg';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { QUEUE_SCHEMA, startQueueRunner } from './runner.ts';

const silent = pino({ level: 'silent' });
const pool = {} as pg.Pool;

/** Runner falso: promise resolve no stop(), como o do Graphile. */
function fakeRunner() {
  let finish!: () => void;
  const promise = new Promise<void>((resolve) => (finish = resolve));
  const stop = vi.fn(() => {
    finish();
    return Promise.resolve();
  });
  const events = new EventEmitter();
  return { runner: { promise, stop, events } as unknown as Runner, stop, events };
}

describe('startQueueRunner', () => {
  it('sobe no schema do motor, sem tratar sinais, e para no stop()', async () => {
    const { runner, stop } = fakeRunner();
    const run = vi.fn<(options: RunnerOptions) => Promise<Runner>>(() => Promise.resolve(runner));

    const queue = startQueueRunner({ pool, taskList: {}, logger: silent, run });
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(run.mock.calls[0]?.[0]).toMatchObject({
      pgPool: pool,
      schema: QUEUE_SCHEMA,
      noHandleSignals: true,
    });

    await queue.stop();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('entrega os eventos de cada runner que sobe ao onEvents', async () => {
    const first = fakeRunner();
    const second = fakeRunner();
    const run = vi
      .fn<(options: RunnerOptions) => Promise<Runner>>()
      .mockResolvedValueOnce(first.runner)
      .mockResolvedValueOnce(second.runner);
    const onEvents = vi.fn();

    const queue = startQueueRunner({
      pool,
      taskList: {},
      logger: silent,
      run,
      retryMs: 5,
      onEvents,
    });
    await vi.waitFor(() => expect(onEvents).toHaveBeenCalledOnce());
    expect(onEvents.mock.calls[0]?.[0]).toBe(first.events);
    // O primeiro runner cai sozinho; o seguinte também é entregue.
    await first.runner.stop();
    await vi.waitFor(() => expect(onEvents).toHaveBeenCalledTimes(2));
    expect(onEvents.mock.calls[1]?.[0]).toBe(second.events);

    await queue.stop();
  });

  it('sem banco, tenta de novo até conseguir', async () => {
    const { runner } = fakeRunner();
    const run = vi
      .fn<(options: RunnerOptions) => Promise<Runner>>()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce(runner);

    const queue = startQueueRunner({ pool, taskList: {}, logger: silent, run, retryMs: 5 });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    await queue.stop();
  });

  it('o stop() durante a espera cancela a nova tentativa', async () => {
    const run = vi.fn((): Promise<Runner> => Promise.reject(new Error('ECONNREFUSED')));

    const queue = startQueueRunner({ pool, taskList: {}, logger: silent, run, retryMs: 60_000 });
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    await queue.stop();
    expect(run).toHaveBeenCalledOnce();
  });

  it('o stop() durante a conexão para o runner assim que ele sobe', async () => {
    const { runner, stop } = fakeRunner();
    let connect!: (value: Runner) => void;
    const run = vi.fn(() => new Promise<Runner>((resolve) => (connect = resolve)));

    const queue = startQueueRunner({ pool, taskList: {}, logger: silent, run });
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    const stopped = queue.stop();
    connect(runner);
    await stopped;
    expect(stop).toHaveBeenCalledOnce();
  });

  it('se o runner cai sozinho, sobe de novo', async () => {
    const first = fakeRunner();
    const second = fakeRunner();
    const run = vi
      .fn<(options: RunnerOptions) => Promise<Runner>>()
      .mockResolvedValueOnce(first.runner)
      .mockResolvedValueOnce(second.runner);

    const queue = startQueueRunner({ pool, taskList: {}, logger: silent, run, retryMs: 5 });
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    await first.runner.stop();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    await queue.stop();
    expect(second.stop).toHaveBeenCalledOnce();
  });

  it('roda o beforeFirstRun antes do primeiro run() e repassa o crontab', async () => {
    const { runner } = fakeRunner();
    const order: string[] = [];
    const beforeFirstRun = vi.fn(() => {
      order.push('before');
      return Promise.resolve();
    });
    const run = vi.fn<(options: RunnerOptions) => Promise<Runner>>(() => {
      order.push('run');
      return Promise.resolve(runner);
    });

    const queue = startQueueRunner({
      pool,
      taskList: {},
      logger: silent,
      run,
      beforeFirstRun,
      crontab: '*/5 * * * * sonda',
    });
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(order).toEqual(['before', 'run']);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ crontab: '*/5 * * * * sonda' });
    await queue.stop();
  });

  it('beforeFirstRun que falha é tentado de novo, sem subir o runner antes de dar certo', async () => {
    const { runner } = fakeRunner();
    const beforeFirstRun = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce(undefined);
    const run = vi.fn<(options: RunnerOptions) => Promise<Runner>>(() => Promise.resolve(runner));

    const queue = startQueueRunner({
      pool,
      taskList: {},
      logger: silent,
      run,
      beforeFirstRun,
      retryMs: 5,
    });
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(beforeFirstRun).toHaveBeenCalledTimes(2);
    await queue.stop();
  });

  it('beforeFirstRun não roda de novo quando o runner cai e volta', async () => {
    const first = fakeRunner();
    const second = fakeRunner();
    const beforeFirstRun = vi.fn(() => Promise.resolve());
    const run = vi
      .fn<(options: RunnerOptions) => Promise<Runner>>()
      .mockResolvedValueOnce(first.runner)
      .mockResolvedValueOnce(second.runner);

    const queue = startQueueRunner({
      pool,
      taskList: {},
      logger: silent,
      run,
      beforeFirstRun,
      retryMs: 5,
    });
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    await first.runner.stop();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(beforeFirstRun).toHaveBeenCalledOnce();
    await queue.stop();
  });

  it('roda o onStart a cada vez que a fila conecta', async () => {
    const first = fakeRunner();
    const second = fakeRunner();
    const run = vi
      .fn<(options: RunnerOptions) => Promise<Runner>>()
      .mockResolvedValueOnce(first.runner)
      .mockResolvedValueOnce(second.runner);
    const onStart = vi.fn(() => Promise.resolve());

    const queue = startQueueRunner({
      pool,
      taskList: {},
      logger: silent,
      run,
      retryMs: 5,
      onStart,
    });
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledOnce());
    await first.runner.stop();
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledTimes(2));
    await queue.stop();
  });

  it('a falha do onStart vai para o log sem derrubar a fila', async () => {
    const { runner, stop } = fakeRunner();
    const run = vi.fn<(options: RunnerOptions) => Promise<Runner>>(() => Promise.resolve(runner));
    const onStart = vi.fn(() => Promise.reject(new Error('banco fora')));
    const lines: string[] = [];
    const logger = pino({ level: 'warn' }, { write: (line: string) => lines.push(line) });

    const queue = startQueueRunner({ pool, taskList: {}, logger, run, onStart });
    await vi.waitFor(() => expect(lines.join('')).toContain('partida da fila'));
    expect(run).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    await queue.stop();
    expect(stop).toHaveBeenCalledOnce();
  });
});
