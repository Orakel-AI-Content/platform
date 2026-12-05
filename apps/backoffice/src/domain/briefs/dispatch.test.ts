import { describe, expect, it, vi } from 'vitest';

import type { Executor } from '../../db/client.ts';
import type { Actor } from '../access/rbac.ts';
import { dispatchBrief, type ArticleProducer } from './dispatch.ts';

// Permissão e motor não configurado são recusados antes de qualquer consulta: o executor
// recusa ser usado e o motor não é chamado.
const untouchable = new Proxy({} as Executor, {
  get() {
    throw new Error('o domínio não deveria consultar o banco');
  },
});

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };

describe('disparo da pauta', () => {
  it('recusa quem não tem content.write, sem chamar o motor', async () => {
    const produce = vi.fn<ArticleProducer>();
    await expect(
      dispatchBrief(untouchable, revisor, 'exemplo-a', 1, { produce, pipelineId: 'example' }),
    ).resolves.toEqual({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para content.write', path: [] }],
    });
    expect(produce).not.toHaveBeenCalled();
  });

  it('recusa com motivo próprio quando o motor não está configurado', async () => {
    await expect(
      dispatchBrief(untouchable, editor, 'exemplo-a', 1, { produce: null, pipelineId: 'example' }),
    ).resolves.toMatchObject({
      ok: false,
      issues: [{ code: 'brief.generator_not_configured' }],
    });
  });
});
