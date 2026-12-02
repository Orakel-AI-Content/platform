import type { JobHelpers } from 'graphile-worker';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createHeartbeatTask, HEARTBEAT_NAME } from './heartbeat.ts';

const helpers = { job: { id: '1' } } as unknown as JobHelpers;
const BASE = 'https://hc-ping.com/chave-de-ping';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const logger = pino(
    { level: 'debug' },
    { write: (line: string) => lines.push(JSON.parse(line) as Record<string, unknown>) },
  );
  return { logger, lines };
}

describe('createHeartbeatTask', () => {
  it('envia o sinal generator para <base>/generator', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    const { logger } = capture();

    await createHeartbeatTask({ logger, heartbeatBaseUrl: BASE, fetch: fetchImpl })({}, helpers);

    expect(HEARTBEAT_NAME).toBe('generator');
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${BASE}/generator`);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
  });

  it('sem a URL, não envia nada', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const { logger } = capture();

    await createHeartbeatTask({ logger, heartbeatBaseUrl: undefined, fetch: fetchImpl })(
      {},
      helpers,
    );

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['a rede falha', () => Promise.reject(new Error('rede'))],
    ['o monitor responde erro', () => Promise.resolve(new Response(null, { status: 503 }))],
  ])('quando %s, resolve sem lançar e loga sem a URL', async (_, respond) => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(respond);
    const { logger, lines } = capture();

    await expect(
      createHeartbeatTask({ logger, heartbeatBaseUrl: BASE, fetch: fetchImpl })({}, helpers),
    ).resolves.toBeUndefined();

    expect(lines.at(-1)).toMatchObject({ msg: 'sinal de vida não enviado' });
    expect(JSON.stringify(lines)).not.toContain('chave-de-ping');
  });
});
