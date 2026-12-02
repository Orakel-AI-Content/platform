import { EventEmitter } from 'node:events';

import type { ErrorEvent } from '@sentry/node';
import type { Job, WorkerEvents } from 'graphile-worker';
import { describe, expect, it } from 'vitest';

import {
  partOf,
  reportJobFailures,
  scrubEvent,
  sentryOptions,
  type FailureReport,
} from './sentry.ts';

function eventWithRequest(): ErrorEvent {
  return {
    type: undefined,
    message: 'falhou',
    user: { email: 'dono@example.com', ip_address: '203.0.113.7' },
    request: {
      method: 'POST',
      url: 'https://backoffice.example.com/api/sites?token=segredo#x',
      query_string: 'token=segredo',
      headers: {
        'cf-access-jwt-assertion': 'eyJ.jwt.assinatura',
        cookie: 'CF_Authorization=abc',
        'user-agent': 'Mozilla',
      },
      cookies: { CF_Authorization: 'abc' },
      data: { senha: 'x' },
    },
  };
}

describe('scrubEvent', () => {
  it('tira cabeçalhos, cookies, corpo, query string e usuário', () => {
    const scrubbed = scrubEvent(eventWithRequest());

    expect(scrubbed.user).toBeUndefined();
    expect(scrubbed.request).toEqual({
      method: 'POST',
      url: 'https://backoffice.example.com/api/sites',
    });
    expect(JSON.stringify(scrubbed)).not.toMatch(/segredo|jwt|CF_Authorization|senha|@|203\.0/);
  });

  it('mantém o evento sem requisição', () => {
    const event: ErrorEvent = { type: undefined, message: 'falhou no job' };
    expect(scrubEvent(event)).toEqual({ type: undefined, message: 'falhou no job' });
  });
});

describe('sentryOptions', () => {
  it('marca a parte, desliga a coleta de dado pessoal e o tracing e filtra antes do envio', () => {
    const options = sentryOptions('web', 'https://k@o.ingest.sentry.io/1');

    expect(options).toMatchObject({
      dsn: 'https://k@o.ingest.sentry.io/1',
      tracesSampleRate: 0,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
      },
      initialScope: { tags: { part: 'web' } },
    });
    expect(options.beforeSend).toBe(scrubEvent);
  });

  it('aplica o filtro do processo depois do scrubEvent', () => {
    const seen: ErrorEvent[] = [];
    const options = sentryOptions('generator', 'https://k@o.ingest.sentry.io/1', (event) => {
      seen.push(structuredClone(event));
      return { ...event, message: 'filtrado' };
    });

    const sent = options.beforeSend(eventWithRequest(), {});

    expect(seen[0]?.user).toBeUndefined();
    expect(seen[0]?.request?.headers).toBeUndefined();
    expect(sent?.message).toBe('filtrado');
  });

  it('descarta o evento quando o filtro do processo devolve null', () => {
    const options = sentryOptions('generator', 'https://k@o.ingest.sentry.io/1', () => null);
    expect(options.beforeSend(eventWithRequest(), {})).toBeNull();
  });
});

describe('partOf', () => {
  it('tira o prefixo backoffice- do nome do serviço', () => {
    expect(partOf('backoffice-worker')).toBe('worker');
    expect(partOf('build-runner')).toBe('build-runner');
    expect(partOf('backoffice-migrate')).toBe('migrate');
  });
});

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
