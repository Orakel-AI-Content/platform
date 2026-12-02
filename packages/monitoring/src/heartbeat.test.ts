import { describe, expect, it, vi } from 'vitest';

import { pingHeartbeat } from './heartbeat.ts';

describe('pingHeartbeat', () => {
  it('sem URL não faz nada', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    expect(await pingHeartbeat(undefined, 'job', fetchImpl)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('pinga <base>/<nome> e nunca lança', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect(await pingHeartbeat('https://hc.exemplo/ping/', 'backup', fetchImpl)).toBe(true);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://hc.exemplo/ping/backup');
    fetchImpl.mockRejectedValueOnce(new Error('rede'));
    expect(await pingHeartbeat('https://hc.exemplo/ping', 'backup', fetchImpl)).toBe(false);
  });
});
