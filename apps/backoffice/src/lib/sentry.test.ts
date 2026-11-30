import type { ErrorEvent } from '@sentry/node';
import { describe, expect, it } from 'vitest';

import { partOf, scrubEvent, sentryOptions } from './sentry.ts';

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
});

describe('partOf', () => {
  it('tira o prefixo backoffice- do nome do serviço', () => {
    expect(partOf('backoffice-worker')).toBe('worker');
    expect(partOf('build-runner')).toBe('build-runner');
    expect(partOf('backoffice-migrate')).toBe('migrate');
  });
});
