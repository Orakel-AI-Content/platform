import { EventEmitter } from 'node:events';

import type { Job, WorkerEvents } from 'graphile-worker';
import { describe, expect, it } from 'vitest';

import { reportJobFailures, type FailureReport } from './sentry.ts';

class IgnoredError extends Error {}

function setup(ignore?: (error: unknown) => boolean) {
  const events = new EventEmitter() as unknown as WorkerEvents;
  const reports: FailureReport[] = [];
  reportJobFailures(events, {
    report: (report) => reports.push(report),
    ...(ignore && { ignore }),
  });
  return { events, reports };
}

const job = {
  id: '42',
  task_identifier: 'generate-article',
  attempts: 3,
  max_attempts: 3,
  payload: { prompt: 'conteúdo que não vai ao Sentry' },
} as unknown as Job;

function emit(events: WorkerEvents, name: 'job:failed' | 'job:error', error: unknown): void {
  (events as unknown as EventEmitter).emit(name, { job, error });
}

describe('reportJobFailures', () => {
  it('relata a falha definitiva com o erro original e o nome da task, sem o payload', () => {
    const { events, reports } = setup();
    const error = new Error('API fora');
    emit(events, 'job:failed', error);
    expect(reports).toEqual([
      {
        error,
        tags: { task: 'generate-article' },
        extra: { jobId: '42', attempts: 3, maxAttempts: 3 },
      },
    ]);
    expect(JSON.stringify(reports[0]?.extra)).not.toContain('conteúdo');
  });

  it('não relata a tentativa que ainda será repetida (job:error)', () => {
    const { events, reports } = setup();
    emit(events, 'job:error', new Error('API fora'));
    expect(reports).toEqual([]);
  });

  it('não relata o erro que a própria task já relatou', () => {
    const { events, reports } = setup((error) => error instanceof IgnoredError);
    emit(events, 'job:failed', new IgnoredError('build de exemplo-a falhou'));
    expect(reports).toEqual([]);
    emit(events, 'job:failed', new Error('outra'));
    expect(reports).toHaveLength(1);
  });
});
