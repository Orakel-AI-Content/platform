import type { JobHelpers } from 'graphile-worker';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as SiteStateModule from '../../domain/builds/site-state.ts';

import type { Db } from '../../db/client.ts';
import { createCheckSiteUpTask, SITE_UP_TIMEOUT_MS, SITE_UP_USER_AGENT } from './check-site-up.ts';

// A consulta é espionada; o banco de verdade fica no contrato (sites.contract.test.ts).
const mocks = vi.hoisted(() => ({ sitesForUpCheck: vi.fn() }));
vi.mock('../../domain/builds/site-state.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof SiteStateModule>()),
  ...mocks,
}));

const db = {} as Db;
const VIGIA = 'https://hc-ping.com/chave';

beforeEach(() => {
  mocks.sitesForUpCheck.mockReset();
  mocks.sitesForUpCheck.mockResolvedValue([
    { siteId: 'exemplo-a', domain: 'exemplo-a.com.br' },
    { siteId: 'exemplo-b', domain: 'exemplo-b.com.br' },
  ]);
});

type Answer = number | Error;

/** `fetch` falso: a página de cada domínio responde o que `pages` diz; o vigia, 200. */
function fakeFetch(pages: Record<string, Answer>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const impl = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({ url, init });
    if (url.startsWith(VIGIA)) return Promise.resolve(new Response(null, { status: 200 }));
    const answer = pages[url];
    if (answer === undefined) return Promise.reject(new Error(`pedido inesperado ${url}`));
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(
      new Response(answer === 204 ? null : '<html></html>', { status: answer }),
    );
  }) as typeof fetch;
  const pings = () => calls.filter((c) => c.url.startsWith(VIGIA)).map((c) => c.url);
  return { impl, calls, pings };
}

async function run(fetchImpl: typeof fetch, baseUrl: string | null = VIGIA) {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  await createCheckSiteUpTask({
    db,
    fetch: fetchImpl,
    heartbeatBaseUrl: () => baseUrl ?? undefined,
  })({}, {
    logger,
  } as unknown as JobHelpers);
  return logger;
}

describe('createCheckSiteUpTask', () => {
  it('página 2xx envia o sinal site-<id> de cada site', async () => {
    const fake = fakeFetch({ 'https://exemplo-a.com.br/': 200, 'https://exemplo-b.com.br/': 204 });

    await run(fake.impl);

    expect(mocks.sitesForUpCheck).toHaveBeenCalledWith(db);
    expect(fake.pings()).toEqual([`${VIGIA}/site-exemplo-a`, `${VIGIA}/site-exemplo-b`]);
  });

  it('pede com user-agent fixo e tempo limite menor que o minuto do cron', async () => {
    const fake = fakeFetch({ 'https://exemplo-a.com.br/': 200, 'https://exemplo-b.com.br/': 200 });

    await run(fake.impl);

    const page = fake.calls.find((c) => c.url === 'https://exemplo-a.com.br/');
    expect(new Headers(page?.init?.headers).get('user-agent')).toBe(SITE_UP_USER_AGENT);
    expect(page?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(SITE_UP_TIMEOUT_MS).toBeLessThan(60_000);
  });

  it.each([
    ['resposta fora de 2xx', 503, 'respondeu 503'],
    [
      'tempo esgotado',
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      'sem resposta em',
    ],
    ['falha de rede', new TypeError('fetch failed'), 'falha de rede'],
  ])(
    '%s não envia o sinal, fica no log e não impede o próximo site',
    async (_caso, answer, motivo) => {
      const fake = fakeFetch({
        'https://exemplo-a.com.br/': answer,
        'https://exemplo-b.com.br/': 200,
      });

      const logger = await run(fake.impl);

      expect(fake.pings()).toEqual([`${VIGIA}/site-exemplo-b`]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('exemplo-a'));
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(motivo));
    },
  );

  it('não lança nem quando todos os sites falham', async () => {
    const fake = fakeFetch({ 'https://exemplo-a.com.br/': 500, 'https://exemplo-b.com.br/': 404 });

    await expect(run(fake.impl)).resolves.toBeDefined();
    expect(fake.pings()).toEqual([]);
  });

  it('sem HEARTBEAT_BASE_URL não consulta os sites nem pede página nenhuma', async () => {
    const fake = fakeFetch({});

    await run(fake.impl, null);
    await run(fake.impl, '');

    expect(mocks.sitesForUpCheck).not.toHaveBeenCalled();
    expect(fake.calls).toEqual([]);
  });

  it('site sem domínio é pulado', async () => {
    mocks.sitesForUpCheck.mockResolvedValue([
      { siteId: 'exemplo-a', domain: undefined },
      { siteId: 'exemplo-b', domain: 'exemplo-b.com.br' },
    ]);
    const fake = fakeFetch({ 'https://exemplo-b.com.br/': 200 });

    const logger = await run(fake.impl);

    expect(fake.calls.map((c) => c.url)).toEqual([
      'https://exemplo-b.com.br/',
      `${VIGIA}/site-exemplo-b`,
    ]);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('exemplo-a'));
  });

  it('sinal recusado pelo vigia fica no log, sem lançar', async () => {
    mocks.sitesForUpCheck.mockResolvedValue([{ siteId: 'exemplo-a', domain: 'exemplo-a.com.br' }]);
    const impl = ((input: string) =>
      Promise.resolve(
        new Response(null, { status: input.startsWith(VIGIA) ? 500 : 200 }),
      )) as typeof fetch;

    const logger = await run(impl);

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('sinal ao vigia'));
  });
});
