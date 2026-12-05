import type { JobHelpers } from 'graphile-worker';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as DailyRoundModule from '../../domain/briefs/daily-round.ts';
import type { DailyRoundReport } from '../../domain/briefs/daily-round.ts';

import type { Db } from '../../db/client.ts';
import { createDailyGenerationTask } from './daily-generation.ts';

// A rodada é espionada: a decisão e o banco ficam no domínio e no contrato
// (daily-generation.contract.test.ts). Aqui, só a delegação, o dia do cron e o aviso de erro.
const mocks = vi.hoisted(() => ({ runDailyRound: vi.fn() }));
vi.mock('../../domain/briefs/daily-round.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof DailyRoundModule>()),
  ...mocks,
}));

const db = { db: true } as unknown as Db;
const produce = vi.fn();
const briefDispatch = { produce, pipelineId: 'example' };
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const helpers = { logger } as unknown as JobHelpers;

const report = (partial: Partial<DailyRoundReport> = {}): DailyRoundReport => ({
  day: '2026-12-06',
  sites: [],
  errors: [],
  ...partial,
});

beforeEach(() => {
  mocks.runDailyRound.mockReset();
  for (const fn of Object.values(logger)) fn.mockReset();
});

describe('task da geração diária', () => {
  it('delega a rodada ao domínio com o motor, o pipeline e o instante agendado pelo cron', async () => {
    mocks.runDailyRound.mockResolvedValue(report());
    const task = createDailyGenerationTask({ db, briefDispatch });
    await task({ _cron: { ts: '2026-12-06T09:00:00.000Z', backfilled: true } }, helpers);
    expect(mocks.runDailyRound).toHaveBeenCalledWith(db, {
      produce,
      pipelineId: 'example',
      now: new Date('2026-12-06T09:00:00.000Z'),
    });
  });

  it('sem o instante do cron (job enfileirado à mão), a rodada usa a hora atual', async () => {
    mocks.runDailyRound.mockResolvedValue(report());
    await createDailyGenerationTask({ db, briefDispatch })({}, helpers);
    expect(mocks.runDailyRound).toHaveBeenCalledWith(db, { produce, pipelineId: 'example' });
  });

  it('registra o desfecho de cada site', async () => {
    mocks.runDailyRound.mockResolvedValue(
      report({
        sites: [
          { siteId: 'a', skipped: false, result: 'gerou', dispatchedCount: 2, failure: null },
          { siteId: 'b', skipped: true },
          { siteId: 'c', skipped: false, result: 'falha_motor', dispatchedCount: 0, failure: 'x' },
        ],
      }),
    );
    await createDailyGenerationTask({ db, briefDispatch })({}, helpers);
    expect(logger.info).toHaveBeenCalledWith('rodada de 2026-12-06 em a: gerou, 2 disparo(s)');
    expect(logger.info).toHaveBeenCalledWith('rodada de 2026-12-06 em b: já feita, pulada');
    expect(logger.warn).toHaveBeenCalledWith(
      'rodada de 2026-12-06 em c: falha do motor depois de 0 disparo(s): x',
    );
  });

  it('com erro inesperado em algum site, falha no fim, citando os sites', async () => {
    mocks.runDailyRound.mockResolvedValue(
      report({ errors: [{ siteId: 'c', error: new Error('quebrou') }] }),
    );
    await expect(createDailyGenerationTask({ db, briefDispatch })({}, helpers)).rejects.toThrow(
      'Rodada diária de 2026-12-06 com erro inesperado em: c',
    );
  });
});
