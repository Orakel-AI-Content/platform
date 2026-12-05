// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import { toast } from '@/components/ui/toast';
import type { LastRound } from '@/domain/briefs/daily-round.ts';
import { GENERATION_ROUND_RESULTS } from '@/db/schema/generation-rounds.ts';

import {
  DailyGenerationCard,
  roundOutcome,
  type DailyGenerationActions,
} from './DailyGenerationCard.tsx';

// Cartão "Geração diária": estado, ritmo e o desfecho da última rodada com a data; com
// content.write, quantidade e teto editáveis, valor inválido barrado no campo e pausar/retomar;
// sem ela, o mesmo texto sem campos nem botões.

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
});
afterEach(async () => {
  act(() => toast.removeAll());
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  cleanup();
  vi.clearAllMocks();
});

const PACE = { dailyCount: 1, reviewQueueLimit: 5, paused: false };
const round = (result: LastRound['result'], dispatchedCount = 0): LastRound => ({
  day: '2026-12-05',
  result,
  dispatchedCount,
});

function actions(): DailyGenerationActions & {
  save: ReturnType<typeof vi.fn>;
  setPaused: ReturnType<typeof vi.fn>;
} {
  return {
    save: vi.fn(() => Promise.resolve<EntityFormResult>({ ok: true, message: 'Ritmo salvo.' })),
    setPaused: vi.fn(() =>
      Promise.resolve<ActionResult>({ ok: true, message: 'Geração diária pausada.' }),
    ),
  };
}

describe('desfecho da última rodada', () => {
  it('tem uma frase para cada desfecho da tabela de rodadas', () => {
    const phrases = GENERATION_ROUND_RESULTS.map((result) => roundOutcome(round(result, 2)));
    expect(phrases).toEqual([
      'Rodada em andamento.',
      '2 pautas disparadas.',
      'Nada gerado: geração pausada.',
      'Nada gerado: fila de revisão no teto.',
      'Nada gerado: faltam pautas.',
      '2 pautas disparadas; faltam pautas.',
      '2 pautas disparadas; depois, o motor não respondeu.',
    ]);
  });

  it('no singular com uma pauta, e falha do motor sem disparo diz só o motivo', () => {
    expect(roundOutcome(round('gerou', 1))).toBe('1 pauta disparada.');
    expect(roundOutcome(round('falha_motor', 0))).toBe('Nada gerado: o motor não respondeu.');
  });
});

describe('DailyGenerationCard', () => {
  it('mostra a data e o motivo da última rodada que não gerou', () => {
    render(<DailyGenerationCard pace={PACE} lastRound={round('teto')} canWrite={false} />);
    const card = screen.getByRole('region', { name: 'Geração diária' });
    expect(card.textContent).toContain(
      'Última rodada, em 05/12/2026: Nada gerado: fila de revisão no teto.',
    );
  });

  it('sem rodada, diz que nenhuma aconteceu', () => {
    render(<DailyGenerationCard pace={PACE} lastRound={null} canWrite={false} />);
    expect(screen.getByText('Nenhuma rodada aconteceu ainda.')).toBeTruthy();
  });

  it('só com site.read, mostra estado e ritmo sem campos nem botões', () => {
    render(
      <DailyGenerationCard
        pace={{ dailyCount: 3, reviewQueueLimit: 7, paused: true }}
        lastRound={round('pausada')}
        canWrite={false}
        actions={actions()}
      />,
    );
    const card = screen.getByRole('region', { name: 'Geração diária' });
    expect(card.textContent).toContain('Estado: Pausada');
    expect(card.textContent).toContain('Artigos por dia: 3');
    expect(card.textContent).toContain('Teto da fila de revisão: 7');
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('com content.write, salva quantidade e teto e relê a tela', async () => {
    const user = userEvent.setup();
    const acts = actions();
    render(<DailyGenerationCard pace={PACE} lastRound={null} canWrite actions={acts} />);
    const daily = screen.getByRole('spinbutton', { name: /Artigos por dia/ });
    await user.clear(daily);
    await user.type(daily, '2');
    const limit = screen.getByRole('spinbutton', { name: /Teto da fila de revisão/ });
    await user.clear(limit);
    await user.type(limit, '8');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() =>
      expect(acts.save).toHaveBeenCalledWith({ dailyCount: 2, reviewQueueLimit: 8 }),
    );
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it('valor inválido mostra o erro no campo e não chama a ação', async () => {
    const user = userEvent.setup();
    const acts = actions();
    render(<DailyGenerationCard pace={PACE} lastRound={null} canWrite actions={acts} />);
    const daily = screen.getByRole('spinbutton', { name: /Artigos por dia/ });
    await user.clear(daily);
    await user.type(daily, '-1');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Informe um número inteiro, zero ou mais')).toBeTruthy();
    expect(daily.getAttribute('aria-invalid')).toBe('true');
    expect(acts.save).not.toHaveBeenCalled();
  });

  it('recusa do domínio volta no campo', async () => {
    const user = userEvent.setup();
    const acts = actions();
    acts.save.mockResolvedValue({
      ok: false,
      message: 'Não foi possível salvar o ritmo.',
      issues: [{ path: ['reviewQueueLimit'], message: 'Teto recusado pelo domínio' }],
    });
    render(<DailyGenerationCard pace={PACE} lastRound={null} canWrite actions={acts} />);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Teto recusado pelo domínio')).toBeTruthy();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('ativa, pausa; pausada, retoma', async () => {
    const user = userEvent.setup();
    const acts = actions();
    const { rerender } = render(
      <DailyGenerationCard pace={PACE} lastRound={null} canWrite actions={acts} />,
    );
    expect(screen.getByRole('region', { name: 'Geração diária' }).textContent).toContain(
      'Estado: Ativa',
    );
    await user.click(screen.getByRole('button', { name: 'Pausar geração' }));
    await waitFor(() => expect(acts.setPaused).toHaveBeenCalledWith(true));
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());

    rerender(
      <DailyGenerationCard
        pace={{ ...PACE, paused: true }}
        lastRound={null}
        canWrite
        actions={acts}
      />,
    );
    expect(screen.getByRole('region', { name: 'Geração diária' }).textContent).toContain(
      'Estado: Pausada',
    );
    await user.click(screen.getByRole('button', { name: 'Retomar geração' }));
    await waitFor(() => expect(acts.setPaused).toHaveBeenCalledWith(false));
  });
});
