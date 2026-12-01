import { describe, expect, it } from 'vitest';

import type { ProviderFailure } from './cloudflare.ts';
import { slackEscape, slackWebhook } from './slack.ts';

const webhookUrl = 'https://hooks.slack.com/services/T000/B000/segredo-do-webhook';

function fakeFetch(response: Response | Error) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init });
    return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
  }) as typeof fetch;
  return { fn, calls };
}

function post(response: Response | Error) {
  const fake = fakeFetch(response);
  return { calls: fake.calls, done: slackWebhook({ webhookUrl, fetch: fake.fn }).post('oi') };
}

function expectFailure(result: unknown, transient: boolean): string {
  expect(result).toMatchObject({ kind: 'falha', transient });
  const message = (result as ProviderFailure).message;
  expect(message).not.toContain('segredo-do-webhook');
  return message;
}

describe('slackWebhook', () => {
  it('publica o texto em JSON no webhook', async () => {
    const { calls, done } = post(new Response('ok'));
    expect(await done).toEqual({ kind: 'ok' });
    expect(calls[0]?.url).toBe(webhookUrl);
    expect(calls[0]?.init?.method).toBe('POST');
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({ text: 'oi' });
  });

  it('rede, 429 e 5xx valem repetir; webhook revogado não; nenhuma mensagem repete a URL', async () => {
    expectFailure(await post(new Error(`falhou ao chamar ${webhookUrl}`)).done, true);
    expectFailure(await post(new Response('rate_limited', { status: 429 })).done, true);
    expectFailure(await post(new Response('service_error', { status: 500 })).done, true);
    expect(
      expectFailure(await post(new Response('no_service', { status: 404 })).done, false),
    ).toMatch(/SLACK_WEBHOOK_URL/);
    expectFailure(await post(new Response(webhookUrl, { status: 400 })).done, false);
  });
});

describe('slackEscape', () => {
  it('escapa os caracteres de controle do mrkdwn', () => {
    expect(slackEscape('a < b && c > d')).toBe('a &lt; b &amp;&amp; c &gt; d');
  });
});
