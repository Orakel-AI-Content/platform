import { describe, expect, it } from 'vitest';

import type { Executor } from '../../db/client.ts';
import { closeRound, getLastRound, planRound, roundDay } from './daily-round.ts';
import { DEFAULT_PACE } from './pace.ts';

const pace = { dailyCount: 3, reviewQueueLimit: 5, paused: false };

describe('plano da rodada diária', () => {
  it('com a geração pausada, não dispara, mesmo com pautas e fila vazia', () => {
    expect(planRound({ ...pace, paused: true }, 0, 10)).toEqual({ result: 'pausada' });
  });

  it('no teto da fila de revisão ou acima, não dispara', () => {
    expect(planRound(pace, 5, 10)).toEqual({ result: 'teto' });
    expect(planRound(pace, 9, 10)).toEqual({ result: 'teto' });
  });

  it('com teto zero, nunca dispara', () => {
    expect(planRound({ ...pace, reviewQueueLimit: 0 }, 0, 10)).toEqual({ result: 'teto' });
  });

  it('com a fila de pautas vazia, não dispara', () => {
    expect(planRound(pace, 0, 0)).toEqual({ result: 'sem_pautas' });
  });

  it('abaixo do teto, pede a quantidade inteira, mesmo que passe do teto', () => {
    expect(planRound(pace, 4, 10)).toEqual({ dispatch: 3 });
  });

  it('com o ritmo padrão, pede um artigo', () => {
    expect(planRound(DEFAULT_PACE, 0, 2)).toEqual({ dispatch: 1 });
  });
});

describe('desfecho da rodada diária', () => {
  it('disparou a quantidade: gerou', () => {
    expect(closeRound(3, 3, null)).toBe('gerou');
  });

  it('disparou menos que a quantidade por falta de pautas: pautas insuficientes', () => {
    expect(closeRound(3, 2, null)).toBe('pautas_insuficientes');
  });

  it('a recusa do motor vence, mesmo depois de disparar alguma', () => {
    expect(closeRound(3, 1, 'Motor fora do ar')).toBe('falha_motor');
  });
});

describe('dia da rodada', () => {
  it('é o dia de São Paulo, não o de UTC', () => {
    expect(roundDay(new Date('2026-12-06T02:00:00Z'))).toBe('2026-12-05');
    expect(roundDay(new Date('2026-12-06T09:00:00Z'))).toBe('2026-12-06');
  });
});

describe('última rodada do site', () => {
  it('recusa ler sem site.read, antes de consultar o banco', async () => {
    const untouchable = new Proxy({} as Executor, {
      get() {
        throw new Error('o domínio não deveria consultar o banco');
      },
    });
    await expect(
      getLastRound(untouchable, { email: 'ninguem@exemplo.com', roles: [] }, 'exemplo-a'),
    ).resolves.toEqual({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para site.read', path: [] }],
    });
  });
});
