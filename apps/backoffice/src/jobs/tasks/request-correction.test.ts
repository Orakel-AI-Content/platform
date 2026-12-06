import type { JobHelpers } from 'graphile-worker';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as CorrectionRequestsModule from '../../domain/reviews/correction-requests.ts';

import type { Db } from '../../db/client.ts';
import { SYSTEM_ACTOR } from '../../domain/access/rbac.ts';
import { createRequestCorrectionTask } from './request-correction.ts';

// O pedido ao motor é espionado: a trava, a idempotência e o banco ficam no domínio e no contrato
// (correction-requests.contract.test.ts). Aqui, só a delegação e o registro de cada desfecho.
const mocks = vi.hoisted(() => ({ requestCorrection: vi.fn() }));
vi.mock('../../domain/reviews/correction-requests.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof CorrectionRequestsModule>()),
  ...mocks,
}));

const db = { db: true } as unknown as Db;
const produce = vi.fn();
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const helpers = { logger } as unknown as JobHelpers;
const task = createRequestCorrectionTask({ db, briefDispatch: { produce } });

beforeEach(() => {
  mocks.requestCorrection.mockReset();
  for (const fn of Object.values(logger)) fn.mockReset();
});

describe('task do pedido de correção ao motor', () => {
  it('delega o pedido ao domínio com o motor e registra a produção', async () => {
    mocks.requestCorrection.mockResolvedValue({
      ok: true,
      value: { status: 'requested', productionId: 'p-1' },
    });

    await task({ requestId: 7 }, helpers);

    expect(mocks.requestCorrection).toHaveBeenCalledWith(db, SYSTEM_ACTOR, 7, produce);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('produção p-1'));
  });

  it('com o motor nulo, passa nulo ao domínio', async () => {
    mocks.requestCorrection.mockResolvedValue({ ok: true, value: { status: 'skipped' } });

    await createRequestCorrectionTask({ db, briefDispatch: { produce: null } })(
      { requestId: 7 },
      helpers,
    );

    expect(mocks.requestCorrection).toHaveBeenCalledWith(db, SYSTEM_ACTOR, 7, null);
  });

  it('falha do motor só avisa no log, sem falhar o job', async () => {
    mocks.requestCorrection.mockResolvedValue({
      ok: true,
      value: { status: 'failed', failure: 'correction.generator_unreachable: fora do ar' },
    });

    await expect(task({ requestId: 7 }, helpers)).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('fora do ar'));
  });

  it('pedido inexistente faz o job falhar', async () => {
    mocks.requestCorrection.mockResolvedValue({
      ok: false,
      issues: [{ code: 'correction.not_found', message: 'Pedido 7 não encontrado', path: [] }],
    });

    await expect(task({ requestId: 7 }, helpers)).rejects.toThrow('Pedido 7 não encontrado');
  });
});
