import { describe, expect, it } from 'vitest';

import type { ProviderFailure } from './cloudflare.ts';
import { nextCursor, searchDate, sentryApi, type SentryResult } from './sentry-api.ts';

type Call = { url: URL; headers: Record<string, string> };

/** fetch falso: devolve as respostas na ordem e guarda as chamadas. */
function fakeFetch(...responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const response = responses.shift();
    if (response === undefined) return Promise.reject(new Error('chamada inesperada'));
    return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
  }) as typeof fetch;
  return { fn, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const token = 'sntrys_'.padEnd(64, 't');

function api(...responses: (Response | Error)[]) {
  const fake = fakeFetch(...responses);
  return {
    ...fake,
    sentry: sentryApi({
      apiUrl: 'https://sentry.io/',
      token,
      org: 'orakel',
      project: 'backoffice',
      fetch: fake.fn,
    }),
  };
}

const issue = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  shortId: `BACKOFFICE-${id}`,
  title: `Error: falha ${id}`,
  culprit: 'src/jobs/x.ts',
  permalink: `https://orakel.sentry.io/issues/${id}/`,
  status: 'unresolved',
  substatus: 'new',
  firstSeen: '2026-11-30T12:00:01.500Z',
  lastSeen: '2026-11-30T12:02:00.000Z',
  ...extra,
});

function expectFailure<T>(result: SentryResult<T>, transient: boolean): string {
  expect(result).toMatchObject({ kind: 'falha', transient });
  const message = (result as ProviderFailure).message;
  expect(message).not.toContain(token);
  return message;
}

describe('searchDate e nextCursor', () => {
  it('data da busca em UTC, sem milissegundos', () => {
    expect(searchDate(new Date('2026-11-30T12:00:01.999Z'))).toBe('2026-11-30T12:00:01');
  });

  it('só segue o cursor de next com resultados', () => {
    const link = (results: string) =>
      `<https://sentry.io/x?cursor=a>; rel="previous"; results="false"; cursor="a", ` +
      `<https://sentry.io/x?cursor=b>; rel="next"; results="${results}"; cursor="b"`;
    expect(nextCursor(link('true'))).toBe('b');
    expect(nextCursor(link('false'))).toBeUndefined();
    expect(nextCursor(null)).toBeUndefined();
  });
});

describe('sentryApi.issuesSeenSince', () => {
  it('lista os problemas do projeto vistos desde a marca, com o token só no cabeçalho', async () => {
    const { sentry, calls } = api(json([issue('1')]));
    const result = await sentry.issuesSeenSince(new Date('2026-11-30T12:00:00.700Z'));

    expect(result).toEqual({
      kind: 'ok',
      value: [
        {
          id: '1',
          shortId: 'BACKOFFICE-1',
          title: 'Error: falha 1',
          culprit: 'src/jobs/x.ts',
          permalink: 'https://orakel.sentry.io/issues/1/',
          status: 'unresolved',
          substatus: 'new',
          firstSeen: new Date('2026-11-30T12:00:01.500Z'),
          lastSeen: new Date('2026-11-30T12:02:00.000Z'),
        },
      ],
    });
    const url = calls[0]?.url;
    expect(`${url?.origin}${url?.pathname}`).toBe(
      'https://sentry.io/api/0/projects/orakel/backoffice/issues/',
    );
    expect(url?.searchParams.get('query')).toBe('lastSeen:>=2026-11-30T12:00:00');
    expect(url?.href).not.toContain(token);
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${token}`);
  });

  it('segue as páginas pelo cabeçalho Link', async () => {
    const next = '<https://sentry.io/x>; rel="next"; results="true"; cursor="0:100:0"';
    const { sentry, calls } = api(json([issue('1')], 200, { link: next }), json([issue('2')]));
    const result = await sentry.issuesSeenSince(new Date());

    expect(result.kind === 'ok' && result.value.map((i) => i.id)).toEqual(['1', '2']);
    expect(calls[1]?.url.searchParams.get('cursor')).toBe('0:100:0');
  });

  it('rede, 429 e 5xx valem repetir; credencial e resposta estranha não', async () => {
    expectFailure(
      await api(new Error(`falhou com ${token}`)).sentry.issuesSeenSince(new Date()),
      true,
    );
    expectFailure(await api(json({}, 429)).sentry.issuesSeenSince(new Date()), true);
    expectFailure(await api(json({}, 502)).sentry.issuesSeenSince(new Date()), true);
    expect(
      expectFailure(
        await api(json({ detail: 'x' }, 401)).sentry.issuesSeenSince(new Date()),
        false,
      ),
    ).toMatch(/SENTRY_API_TOKEN/);
    expectFailure(
      await api(json({ detail: token }, 400)).sentry.issuesSeenSince(new Date()),
      false,
    );
    expectFailure(await api(json({ x: 1 })).sentry.issuesSeenSince(new Date()), false);
    expectFailure(await api(json([{ id: '1' }])).sentry.issuesSeenSince(new Date()), false);
  });
});

describe('sentryApi.unresolvedIssues', () => {
  it('lista os abertos do projeto por frequência, com a contagem, em todas as páginas', async () => {
    const next = '<https://sentry.io/x>; rel="next"; results="true"; cursor="0:100:0"';
    const { sentry, calls } = api(
      json([issue('1', { count: '150' })], 200, { link: next }),
      json([issue('2', { count: '3', substatus: 'ongoing' })]),
    );
    const result = await sentry.unresolvedIssues();

    expect(result.kind === 'ok' && result.value.map((i) => [i.id, i.count])).toEqual([
      ['1', 150],
      ['2', 3],
    ]);
    const url = calls[0]?.url;
    expect(`${url?.origin}${url?.pathname}`).toBe(
      'https://sentry.io/api/0/projects/orakel/backoffice/issues/',
    );
    expect(url?.searchParams.get('query')).toBe('is:unresolved');
    expect(url?.searchParams.get('sort')).toBe('freq');
    expect(calls[1]?.url.searchParams.get('cursor')).toBe('0:100:0');
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${token}`);
  });

  it('contagem ausente ou inválida é resposta inesperada; falha sem o token', async () => {
    expectFailure(await api(json([issue('1')])).sentry.unresolvedIssues(), false);
    expectFailure(await api(json([issue('1', { count: 'x' })])).sentry.unresolvedIssues(), false);
    expectFailure(await api(new Error(`falhou com ${token}`)).sentry.unresolvedIssues(), true);
    expectFailure(await api(json({ detail: token }, 400)).sentry.unresolvedIssues(), false);
  });
});

describe('sentryApi.lastRegression e part', () => {
  it('pega a regressão mais recente da atividade do problema', async () => {
    const { sentry, calls } = api(
      json({
        activity: [
          { type: 'set_regression', dateCreated: '2026-11-30T12:01:00Z' },
          { type: 'set_resolved', dateCreated: '2026-11-30T11:00:00Z' },
          { type: 'set_regression', dateCreated: '2026-11-20T12:00:00Z' },
        ],
      }),
    );
    expect(await sentry.lastRegression('42')).toEqual({
      kind: 'ok',
      value: new Date('2026-11-30T12:01:00Z'),
    });
    expect(calls[0]?.url.pathname).toBe('/api/0/organizations/orakel/issues/42/');
  });

  it('sem regressão, sem valor', async () => {
    expect(await api(json({ activity: [] })).sentry.lastRegression('42')).toEqual({
      kind: 'ok',
      value: undefined,
    });
  });

  it('a parte é o valor mais frequente da tag; 404 é problema sem a tag', async () => {
    const { sentry, calls } = api(
      json({ key: 'part', topValues: [{ value: 'worker', count: 10 }] }),
      json({ detail: 'not found' }, 404),
    );
    expect(await sentry.part('42')).toEqual({ kind: 'ok', value: 'worker' });
    expect(calls[0]?.url.pathname).toBe('/api/0/organizations/orakel/issues/42/tags/part/');
    expect(await sentry.part('43')).toEqual({ kind: 'ok', value: undefined });
  });
});
