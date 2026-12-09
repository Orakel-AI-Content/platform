import { describe, expect, it } from 'vitest';

import type { Executor } from '../../db/client.ts';
import type { Actor } from '../access/rbac.ts';
import {
  activeBriefTopics,
  createBrief,
  createBriefs,
  deleteBrief,
  discardBrief,
  isWaiting,
  listBriefs,
  reorderBriefs,
  retryBrief,
  updateBrief,
} from './briefs.ts';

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

describe('fila de pautas', () => {
  it('aguarda só sem produção e sem descarte', () => {
    expect(isWaiting({ productionId: null, discardedAt: null })).toBe(true);
    expect(isWaiting({ productionId: 'p-1', discardedAt: null })).toBe(false);
    expect(isWaiting({ productionId: null, discardedAt: new Date() })).toBe(false);
  });

  it('recusa listar sem site.read', async () => {
    await expect(listBriefs(untouchable, nobody, 'exemplo-a')).resolves.toEqual(
      forbidden('site.read'),
    );
  });

  it('recusa gravar sem content.write', async () => {
    const input = { topic: 'Adubação', authorId: 1 };
    await expect(createBrief(untouchable, revisor, 'exemplo-a', input)).resolves.toEqual(
      forbidden('content.write'),
    );
    await expect(updateBrief(untouchable, revisor, 'exemplo-a', 1, input)).resolves.toEqual(
      forbidden('content.write'),
    );
    await expect(deleteBrief(untouchable, revisor, 'exemplo-a', 1)).resolves.toEqual(
      forbidden('content.write'),
    );
    await expect(reorderBriefs(untouchable, revisor, 'exemplo-a', [1])).resolves.toEqual(
      forbidden('content.write'),
    );
    await expect(retryBrief(untouchable, revisor, 'exemplo-a', 1)).resolves.toEqual(
      forbidden('content.write'),
    );
    await expect(discardBrief(untouchable, revisor, 'exemplo-a', 1)).resolves.toEqual(
      forbidden('content.write'),
    );
  });

  it('recusa tema vazio e autor inválido sem consultar o banco', async () => {
    await expect(
      createBrief(untouchable, editor, 'exemplo-a', { topic: '   ', authorId: 0 }),
    ).resolves.toEqual({
      ok: false,
      issues: [
        { code: 'brief.topic_required', message: 'Informe o tema', path: ['topic'] },
        { code: 'brief.author_required', message: 'Escolha o autor', path: ['authorId'] },
      ],
    });
    await expect(
      updateBrief(untouchable, editor, 'exemplo-a', 1, { topic: 'Poda', authorId: '1' }),
    ).resolves.toMatchObject({ ok: false, issues: [{ code: 'brief.author_required' }] });
  });
});

describe('sugestões aprovadas', () => {
  it('recusa sem content.write e sem site.read antes de consultar o banco', async () => {
    await expect(
      createBriefs(untouchable, revisor, 'exemplo-a', { topics: ['Poda'], authorId: 1 }),
    ).resolves.toEqual(forbidden('content.write'));
    await expect(activeBriefTopics(untouchable, nobody, 'exemplo-a')).resolves.toEqual(
      forbidden('site.read'),
    );
  });

  const tooMany = Array.from({ length: 21 }, (_, index) => `Tema ${String(index)}`);

  it.each([
    [{ topics: [], authorId: 1 }, 'brief.topics_required'],
    [{ topics: 'Poda', authorId: 1 }, 'brief.topics_required'],
    [{ topics: tooMany, authorId: 1 }, 'brief.topics_too_many'],
    [{ topics: ['Poda', ' '], authorId: 1 }, 'brief.topic_required'],
    [{ topics: ['Poda', 3], authorId: 1 }, 'brief.topic_required'],
    [{ topics: ['Poda'], authorId: undefined }, 'brief.author_required'],
  ])('recusa o lote %j sem consultar o banco', async (input, code) => {
    await expect(createBriefs(untouchable, editor, 'exemplo-a', input)).resolves.toMatchObject({
      ok: false,
      issues: [{ code }],
    });
  });
});
