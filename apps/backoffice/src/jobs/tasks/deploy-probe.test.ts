import type { JobHelpers } from 'graphile-worker';
import { describe, expect, it, vi } from 'vitest';

import { DEPLOY_PROBE_TASK, deployProbe } from './deploy-probe.ts';

describe('deploy-probe', () => {
  it('conclui sem gravar nada, só com o log', async () => {
    const info = vi.fn();
    const helpers = { logger: { info } } as unknown as JobHelpers;

    await expect(deployProbe({}, helpers)).resolves.toBeUndefined();
    expect(info).toHaveBeenCalledWith('sonda do deploy processada');
    expect(DEPLOY_PROBE_TASK).toBe('deploy-probe');
  });
});
