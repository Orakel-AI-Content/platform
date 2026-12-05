import { beforeEach, describe, expect, it, vi } from 'vitest';

import { savePaceAction, setGenerationPausedAction } from './pace-actions.ts';

// Cartão "Geração diária" (workspace#170, R1 e R3): as ações só delegam ao domínio do ritmo
// numa transação e traduzem o Result; recusa do domínio vai para o campo e nada é revalidado.

const mocks = vi.hoisted(() => ({
  currentActor: vi.fn(),
  savePace: vi.fn(),
  setPaused: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/auth/request-actor.ts', () => ({ currentActor: mocks.currentActor }));
vi.mock('@/db/client.ts', () => ({
  getDb: () => ({ db: { transaction: (fn: (tx: unknown) => unknown) => fn('tx') } }),
}));
vi.mock('@/domain/briefs/pace.ts', () => ({
  savePace: mocks.savePace,
  setPaused: mocks.setPaused,
}));

const editor = { email: 'editor@orakel.local', roles: ['editor'] };
const SITE = 'exemplo-a';
const saved = { ok: true, value: { updatedAt: new Date() } };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.currentActor.mockResolvedValue({ ok: true, value: editor });
});

describe('savePaceAction', () => {
  it('delega quantidade e teto ao domínio e revalida a tela Pautas', async () => {
    mocks.savePace.mockResolvedValue(saved);
    await expect(savePaceAction(SITE, { dailyCount: 2, reviewQueueLimit: 8 })).resolves.toEqual({
      ok: true,
      message: 'Ritmo salvo.',
    });
    expect(mocks.savePace).toHaveBeenCalledWith('tx', editor, SITE, {
      dailyCount: 2,
      reviewQueueLimit: 8,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/sites/${SITE}/pautas`);
  });

  it('valor inválido volta com a issue no campo e não revalida', async () => {
    mocks.savePace.mockResolvedValue({
      ok: false,
      issues: [
        {
          code: 'pace.daily_count_invalid',
          message: 'Informe um número inteiro, zero ou mais',
          path: ['dailyCount'],
        },
      ],
    });
    await expect(savePaceAction(SITE, { dailyCount: -1, reviewQueueLimit: 5 })).resolves.toEqual({
      ok: false,
      message: 'Não foi possível salvar o ritmo.',
      issues: [{ path: ['dailyCount'], message: 'Informe um número inteiro, zero ou mais' }],
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('sem sessão, recusa sem chamar o domínio', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });
    await expect(savePaceAction(SITE, { dailyCount: 1, reviewQueueLimit: 5 })).resolves.toEqual({
      ok: false,
      message: 'Sessão inválida; entre de novo.',
      issues: [],
    });
    expect(mocks.savePace).not.toHaveBeenCalled();
  });
});

describe('setGenerationPausedAction', () => {
  it('pausa e retoma pelo domínio, com a mensagem de cada uma', async () => {
    mocks.setPaused.mockResolvedValue(saved);
    await expect(setGenerationPausedAction(SITE, true)).resolves.toEqual({
      ok: true,
      message: 'Geração diária pausada.',
    });
    await expect(setGenerationPausedAction(SITE, false)).resolves.toEqual({
      ok: true,
      message: 'Geração diária retomada.',
    });
    expect(mocks.setPaused.mock.calls).toEqual([
      ['tx', editor, SITE, true],
      ['tx', editor, SITE, false],
    ]);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(2);
  });

  it('recusa do domínio volta com o motivo, sem revalidar', async () => {
    mocks.setPaused.mockResolvedValue({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para content.write', path: [] }],
    });
    await expect(setGenerationPausedAction(SITE, true)).resolves.toEqual({
      ok: false,
      message: 'Sem permissão para content.write',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('sem sessão, recusa sem chamar o domínio', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });
    await expect(setGenerationPausedAction(SITE, false)).resolves.toEqual({
      ok: false,
      message: 'Sessão inválida; entre de novo.',
    });
    expect(mocks.setPaused).not.toHaveBeenCalled();
  });
});
