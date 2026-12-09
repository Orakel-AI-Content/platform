import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Executor } from '../../db/client.ts';
import type { Actor } from '../access/rbac.ts';
import type { Brief } from './briefs.ts';

// A situação de cada pauta: o que está gravado decide sem o motor; só a pauta com produção e sem
// desfecho pergunta o andamento, e o final é gravado. O motor fora do ar não derruba a fila.

const state = vi.hoisted(() => ({ briefs: [] as unknown[], listed: true }));

vi.mock('./briefs.ts', () => ({
  listBriefs: () =>
    Promise.resolve(
      state.listed
        ? { ok: true, value: state.briefs }
        : { ok: false, issues: [{ code: 'forbidden', message: 'Sem permissão', path: [] }] },
    ),
}));

const { listBriefQueue, readBriefProgress, storedSituation } = await import('./brief-state.ts');

const actor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };

const brief = (id: number, fields: Partial<Brief> = {}): Brief => ({
  id,
  topic: `Pauta ${id}`,
  authorId: 1,
  productionId: null,
  outcome: null,
  stopReason: null,
  contentId: null,
  discardedAt: null,
  createdBy: 'editor@exemplo.com',
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...fields,
});

const base = {
  siteId: 'exemplo-a',

  pipelineId: 'article',

  stages: ['research', 'write'],

  completedStages: [],
};
const progress = {
  queued: { ...base, status: 'queued', currentStage: null, contentId: null },
  running: { ...base, status: 'running', currentStage: 'write', contentId: null },
  completed: { ...base, status: 'completed', currentStage: null, contentId: 42 },
  stopped: {
    ...base,
    status: 'stopped',
    currentStage: null,
    contentId: null,
    stopReason: 'cost_ceiling',
    stoppedAtStage: 'write',
  },
} as const;

/** Executor que só aceita a gravação do desfecho e guarda o que foi gravado. */
function fakeDb() {
  const writes: Record<string, unknown>[] = [];
  const db = {
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          writes.push(values);
          return Promise.resolve();
        },
      }),
    }),
  } as unknown as Executor;
  return { db, writes };
}

const reader = (answers: Record<string, keyof typeof progress | 'fora'>) =>
  vi.fn((productionId: string) => {
    const answer = answers[productionId];
    if (answer === undefined || answer === 'fora') {
      return Promise.resolve({
        ok: false as const,
        error: { kind: 'unreachable' as const, message: 'motor fora do ar' },
      });
    }
    return Promise.resolve({
      ok: true as const,
      value: { ...progress[answer], productionId },
    });
  });

beforeEach(() => {
  state.briefs = [];
  state.listed = true;
});

describe('situação gravada', () => {
  it('decide sem o motor o que já está na pauta', () => {
    expect(storedSituation(brief(1))).toEqual({ state: 'aguardando' });
    expect(storedSituation(brief(1, { discardedAt: new Date() }))).toEqual({
      state: 'descartada',
    });
    expect(
      storedSituation(brief(1, { productionId: 'p', outcome: 'completed', contentId: 7 })),
    ).toEqual({ state: 'entregue', contentId: 7 });
    expect(
      storedSituation(brief(1, { productionId: 'p', outcome: 'stopped', stopReason: 'stalled' })),
    ).toEqual({ state: 'parada', stopReason: 'stalled' });
    expect(storedSituation(brief(1, { productionId: 'p' }))).toBeNull();
  });

  it('descartada vence a produção e o desfecho', () => {
    expect(
      storedSituation(
        brief(1, {
          productionId: 'p',
          outcome: 'stopped',
          stopReason: 'stalled',
          discardedAt: new Date(),
        }),
      ),
    ).toEqual({ state: 'descartada' });
  });
});

describe('fila com a situação', () => {
  it('mostra as cinco situações e só pergunta ao motor pelas pautas sem desfecho', async () => {
    state.briefs = [
      brief(1),
      brief(2, { productionId: 'p-fila' }),
      brief(3, { productionId: 'p-curso' }),
      brief(4, { productionId: 'p-ok' }),
      brief(5, { productionId: 'p-parou' }),
      brief(6, { productionId: 'p-descartada', discardedAt: new Date() }),
      brief(7, { productionId: 'p-gravada', outcome: 'completed', contentId: 9 }),
    ];
    const { db, writes } = fakeDb();
    const read = reader({
      'p-fila': 'queued',
      'p-curso': 'running',
      'p-ok': 'completed',
      'p-parou': 'stopped',
    });

    const result = await listBriefQueue(db, actor, 'exemplo-a', read);

    if (!result.ok) throw new Error('fila recusada');
    expect(result.value.progressUnavailable).toBe(false);
    expect(result.value.briefs.map((b) => b.situation)).toEqual([
      { state: 'aguardando' },
      {
        state: 'em_producao',
        progress: { stages: ['research', 'write'], completedStages: [], currentStage: null },
      },
      {
        state: 'em_producao',
        progress: { stages: ['research', 'write'], completedStages: [], currentStage: 'write' },
      },
      { state: 'entregue', contentId: 42 },
      { state: 'parada', stopReason: 'cost_ceiling' },
      { state: 'descartada' },
      { state: 'entregue', contentId: 9 },
    ]);
    expect(read.mock.calls.map(([id]) => id).sort()).toEqual([
      'p-curso',
      'p-fila',
      'p-ok',
      'p-parou',
    ]);
    expect(writes).toEqual([
      expect.objectContaining({ outcome: 'completed', stopReason: null, contentId: 42 }),
      expect.objectContaining({ outcome: 'stopped', stopReason: 'cost_ceiling', contentId: null }),
    ]);
  });

  it('com o motor fora do ar, a pauta fica em produção, nada é gravado e a fila avisa', async () => {
    state.briefs = [
      brief(1, { productionId: 'p-fora' }),
      brief(2, { productionId: 'p-gravada', outcome: 'stopped', stopReason: 'stalled' }),
    ];
    const { db, writes } = fakeDb();

    const result = await listBriefQueue(db, actor, 'exemplo-a', reader({ 'p-fora': 'fora' }));

    expect(result).toMatchObject({
      ok: true,
      value: {
        progressUnavailable: true,
        briefs: [
          { situation: { state: 'em_producao', progress: null } },
          { situation: { state: 'parada', stopReason: 'stalled' } },
        ],
      },
    });
    expect(writes).toEqual([]);
  });

  it('sem o motor configurado, avisa só se houver pauta para perguntar', async () => {
    const { db } = fakeDb();
    state.briefs = [brief(1), brief(2, { productionId: 'p', outcome: 'completed' })];
    expect(await listBriefQueue(db, actor, 'exemplo-a', null)).toMatchObject({
      ok: true,
      value: { progressUnavailable: false },
    });
    state.briefs = [brief(1, { productionId: 'p' })];
    expect(await listBriefQueue(db, actor, 'exemplo-a', null)).toMatchObject({
      ok: true,
      value: {
        progressUnavailable: true,
        briefs: [{ situation: { state: 'em_producao', progress: null } }],
      },
    });
  });

  it('repassa a recusa da listagem sem perguntar ao motor', async () => {
    state.listed = false;
    const read = reader({});
    const result = await listBriefQueue(fakeDb().db, actor, 'exemplo-a', read);
    expect(result).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('andamento de uma pauta', () => {
  it('sem produção, não pergunta ao motor e não há andamento', async () => {
    const { db, writes } = fakeDb();
    const read = reader({});

    expect(await readBriefProgress(db, brief(1), read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('em curso, devolve a situação e o andamento do motor, sem gravar', async () => {
    const { db, writes } = fakeDb();

    const reading = await readBriefProgress(
      db,
      brief(1, { productionId: 'p' }),
      reader({ p: 'running' }),
    );

    expect(reading).toEqual({
      situation: {
        state: 'em_producao',
        progress: { stages: ['research', 'write'], completedStages: [], currentStage: 'write' },
      },
      progress: { ...progress.running, productionId: 'p' },
    });
    expect(writes).toEqual([]);
  });

  it('com o desfecho gravado, pergunta ao motor mesmo assim e não grava de novo', async () => {
    const { db, writes } = fakeDb();
    const read = reader({ p: 'stopped' });

    const reading = await readBriefProgress(
      db,
      brief(1, { productionId: 'p', outcome: 'stopped', stopReason: 'cost_ceiling' }),
      read,
    );

    expect(read).toHaveBeenCalledWith('p');
    expect(reading).toEqual({
      situation: { state: 'parada', stopReason: 'cost_ceiling' },
      progress: { ...progress.stopped, productionId: 'p' },
    });
    expect(writes).toEqual([]);
  });

  it.each([
    ['completed', { state: 'entregue', contentId: 42 }, { outcome: 'completed', contentId: 42 }],
    [
      'stopped',
      { state: 'parada', stopReason: 'cost_ceiling' },
      { outcome: 'stopped', stopReason: 'cost_ceiling' },
    ],
  ] as const)(
    'sem desfecho e com o motor em %s, grava o desfecho',
    async (status, situation, written) => {
      const { db, writes } = fakeDb();

      const reading = await readBriefProgress(
        db,
        brief(1, { productionId: 'p' }),
        reader({ p: status }),
      );

      expect(reading?.situation).toEqual(situation);
      expect(reading?.progress?.status).toBe(status);
      expect(writes).toEqual([expect.objectContaining(written)]);
    },
  );

  it('com o motor fora do ar ou não configurado, vale a situação gravada, sem andamento nem gravação', async () => {
    const { db, writes } = fakeDb();
    const stopped = brief(1, { productionId: 'p', outcome: 'stopped', stopReason: 'stalled' });

    expect(await readBriefProgress(db, stopped, reader({ p: 'fora' }))).toEqual({
      situation: { state: 'parada', stopReason: 'stalled' },
      progress: null,
    });
    expect(await readBriefProgress(db, brief(2, { productionId: 'p' }), null)).toEqual({
      situation: { state: 'em_producao', progress: null },
      progress: null,
    });
    expect(writes).toEqual([]);
  });
});
