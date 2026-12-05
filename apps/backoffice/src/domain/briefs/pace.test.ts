import { describe, expect, it } from 'vitest';

import type { Executor } from '../../db/client.ts';
import type { Actor } from '../access/rbac.ts';
import { getPace, savePace, setPaused } from './pace.ts';

// A permissão e a validação vêm antes de qualquer consulta: o executor recusa ser usado.
const untouchable = new Proxy({} as Executor, {
  get() {
    throw new Error('o domínio não deveria consultar o banco');
  },
});

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };
const nobody: Actor = { email: 'ninguem@exemplo.com', roles: [] };

const forbidden = (action: string) => ({
  ok: false,
  issues: [{ code: 'forbidden', message: `Sem permissão para ${action}`, path: [] }],
});

describe('ritmo da geração diária', () => {
  it('recusa ler sem site.read', async () => {
    await expect(getPace(untouchable, nobody, 'exemplo-a')).resolves.toEqual(
      forbidden('site.read'),
    );
  });

  it('recusa gravar, pausar e retomar sem content.write', async () => {
    const input = { dailyCount: 2, reviewQueueLimit: 3 };
    await expect(savePace(untouchable, revisor, 'exemplo-a', input)).resolves.toEqual(
      forbidden('content.write'),
    );
    await expect(setPaused(untouchable, revisor, 'exemplo-a', true)).resolves.toEqual(
      forbidden('content.write'),
    );
    await expect(setPaused(untouchable, revisor, 'exemplo-a', false)).resolves.toEqual(
      forbidden('content.write'),
    );
  });

  it.each([-1, 1.5, '2', null, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
    'recusa %s na quantidade e no teto sem consultar o banco',
    async (value) => {
      const result = await savePace(untouchable, editor, 'exemplo-a', {
        dailyCount: value,
        reviewQueueLimit: value,
      });
      expect(result).toEqual({
        ok: false,
        issues: [
          expect.objectContaining({ code: 'pace.daily_count_invalid', path: ['dailyCount'] }),
          expect.objectContaining({
            code: 'pace.review_queue_limit_invalid',
            path: ['reviewQueueLimit'],
          }),
        ],
      });
    },
  );
});
