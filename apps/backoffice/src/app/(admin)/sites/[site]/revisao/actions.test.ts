import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  acceptSuggestionAction,
  amendAction,
  approveAction,
  approveBatchAction,
  approvePublishAction,
  approveScheduleAction,
  confirmAction,
  confirmAllAction,
  returnAction,
} from './actions.ts';

// A action só traduz: sessão → recusa, Result do domínio → resumo do formulário ou mensagem,
// sucesso → revalida a revisão (e, na aprovação, a fila e o conteúdo). Regras e permissão estão
// no contrato do domínio.

const mocks = vi.hoisted(() => ({
  currentActor: vi.fn(),
  approveVersion: vi.fn(),
  approveAndPublish: vi.fn(),
  approveAndPublishBatch: vi.fn(),
  approveAndSchedule: vi.fn(),
  amendInReview: vi.fn(),
  acceptTaxonomySuggestion: vi.fn(),
  nextInReviewQueue: vi.fn(),
  returnVersion: vi.fn(),
  resourcesFor: vi.fn(),
  setConfirmation: vi.fn(),
  setAllConfirmations: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/auth/request-actor.ts', () => ({ currentActor: mocks.currentActor }));
vi.mock('@/db/client.ts', () => ({
  getDb: () => ({ db: { transaction: (fn: (tx: unknown) => unknown) => fn({}) } }),
}));
vi.mock('@/domain/content/contents.ts', () => ({
  amendInReview: mocks.amendInReview,
  nextInReviewQueue: mocks.nextInReviewQueue,
}));
vi.mock('@/domain/content/taxonomies.ts', () => ({
  acceptTaxonomySuggestion: mocks.acceptTaxonomySuggestion,
}));
vi.mock('@/domain/sites/sites.ts', () => ({ resourcesFor: mocks.resourcesFor }));
vi.mock('@/domain/reviews/reviews.ts', () => ({
  approveVersion: mocks.approveVersion,
  approveAndPublish: mocks.approveAndPublish,
  approveAndPublishBatch: mocks.approveAndPublishBatch,
  approveAndSchedule: mocks.approveAndSchedule,
  returnVersion: mocks.returnVersion,
}));
vi.mock('@/domain/reviews/confirmations.ts', () => ({
  setConfirmation: mocks.setConfirmation,
  setAllConfirmations: mocks.setAllConfirmations,
}));

const revisor = { email: 'revisor@orakel.local', roles: ['revisor'] };
const forbidden = {
  ok: false,
  issues: [{ code: 'forbidden', message: 'Sem permissão para content.publish', path: [] }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentActor.mockResolvedValue({ ok: true, value: revisor });
  mocks.setConfirmation.mockResolvedValue({ ok: true, value: { confirmed: [] } });
  mocks.resourcesFor.mockResolvedValue({ release: 'r1' });
  mocks.nextInReviewQueue.mockResolvedValue({ ok: true, value: 7 });
});

describe('aprovar na tela de revisão', () => {
  it('sem sessão não chama o domínio nem revalida', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    expect(await approveAction('exemplo-a', 1, 2)).toEqual({
      ok: false,
      message: 'Sessão inválida; entre de novo.',
      issues: [{ path: [], message: 'Sessão inválida; entre de novo.' }],
    });
    expect(mocks.setConfirmation).not.toHaveBeenCalled();
    expect(mocks.approveVersion).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('recusa do domínio volta como resumo do formulário e não revalida', async () => {
    mocks.approveVersion.mockResolvedValue({
      ok: false,
      issues: [
        {
          code: 'review.checklist_incomplete',
          message: 'Marque todos os itens do checklist',
          path: ['checklist'],
        },
      ],
    });

    expect(await approveAction('exemplo-a', 1, 2)).toEqual({
      ok: false,
      message: 'Não foi possível aprovar.',
      issues: [{ path: [], message: 'Marque todos os itens do checklist' }],
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('aprova a versão vista sem gravar confirmações e revalida a fila, a revisão e o conteúdo', async () => {
    mocks.approveVersion.mockResolvedValue({ ok: true, value: { reviewId: 9 } });

    expect(await approveAction('exemplo-a', 1, 2)).toEqual({
      ok: true,
      message: 'Versão 2 aprovada.',
      next: 7,
    });
    expect(mocks.approveVersion).toHaveBeenCalledWith({}, revisor, 'exemplo-a', 1, 2);
    expect(mocks.setConfirmation).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenNthCalledWith(1, '/sites/exemplo-a/revisao');
    expect(mocks.revalidatePath).toHaveBeenNthCalledWith(2, '/sites/exemplo-a/revisao/1');
    expect(mocks.revalidatePath).toHaveBeenNthCalledWith(3, '/sites/exemplo-a/conteudos/1');
  });
});

describe('aprovar e publicar ou agendar na tela de revisão (workspace#89)', () => {
  const outcome = (value: object) => ({
    ok: true,
    value: { reviewId: 9, publicationId: 4, overflowed: false, ...value },
  });
  const overflow =
    'O dia pedido já tinha atingido o limite diário de publicações do site; a publicação foi para o próximo dia com vaga, no mesmo horário.';

  it('sem sessão não chama o domínio nem revalida', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });
    const refused = {
      ok: false,
      message: 'Sessão inválida; entre de novo.',
      issues: [{ path: [], message: 'Sessão inválida; entre de novo.' }],
    };

    expect(await approvePublishAction('exemplo-a', 1, 2)).toEqual(refused);
    expect(await approveScheduleAction('exemplo-a', 1, 2, '2026-11-20T13:00:00.000Z')).toEqual(
      refused,
    );
    expect(mocks.approveAndPublish).not.toHaveBeenCalled();
    expect(mocks.approveAndSchedule).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('publicada na hora: diz que o artigo foi ao ar e revalida a fila, a revisão e o conteúdo', async () => {
    mocks.approveAndPublish.mockResolvedValue(
      outcome({ outcome: 'published', at: new Date('2026-11-12T13:00:00Z') }),
    );

    expect(await approvePublishAction('exemplo-a', 1, 2)).toEqual({
      ok: true,
      message: 'Versão 2 aprovada: o artigo foi ao ar.',
      next: 7,
    });
    expect(mocks.approveAndPublish).toHaveBeenCalledWith({}, revisor, 'exemplo-a', 1, 2);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/revisao');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/conteudos/1');
  });

  it('agendada: passa o instante ISO ao domínio e diz a data e a hora de São Paulo', async () => {
    mocks.approveAndSchedule.mockResolvedValue(
      outcome({ outcome: 'scheduled', at: new Date('2026-11-20T13:00:00.000Z') }),
    );

    expect(await approveScheduleAction('exemplo-a', 1, 2, '2026-11-20T13:00:00.000Z')).toEqual({
      ok: true,
      message: 'Versão 2 aprovada: o artigo foi agendado para 20/11/2026, 10:00 BRT.',
      next: 7,
    });
    expect(mocks.approveAndSchedule).toHaveBeenCalledWith(
      {},
      revisor,
      'exemplo-a',
      1,
      2,
      new Date('2026-11-20T13:00:00.000Z'),
    );
  });

  it('com o dia cheio, publicar na hora vira agendamento na próxima vaga, com o aviso', async () => {
    mocks.approveAndPublish.mockResolvedValue(
      outcome({ outcome: 'scheduled', at: new Date('2026-11-13T13:00:00Z'), overflowed: true }),
    );

    expect(await approvePublishAction('exemplo-a', 1, 2)).toEqual({
      ok: true,
      message: 'Versão 2 aprovada: o artigo foi agendado para 13/11/2026, 10:00 BRT.',
      warning: overflow,
      next: 7,
    });
  });

  it('com o dia escolhido cheio, o agendamento vai para a próxima vaga, com o aviso', async () => {
    mocks.approveAndSchedule.mockResolvedValue(
      outcome({ outcome: 'scheduled', at: new Date('2026-11-21T13:00:00Z'), overflowed: true }),
    );

    const result = await approveScheduleAction('exemplo-a', 1, 2, '2026-11-20T13:00:00.000Z');
    expect(result).toMatchObject({ ok: true, warning: overflow });
  });

  it('recusa do domínio volta como resumo do formulário e não revalida', async () => {
    mocks.approveAndPublish.mockResolvedValue({
      ok: false,
      issues: [
        {
          code: 'publication.no_slot',
          message: 'O site exemplo-a não tem vaga de publicação nos próximos 30 dias',
          path: [],
        },
      ],
    });

    expect(await approvePublishAction('exemplo-a', 1, 2)).toEqual({
      ok: false,
      message: 'Não foi possível aprovar.',
      issues: [
        { path: [], message: 'O site exemplo-a não tem vaga de publicação nos próximos 30 dias' },
      ],
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('aprovar e publicar em lote na fila (#776)', () => {
  const items = [
    { contentId: 1, version: 2 },
    { contentId: 3, version: 5 },
    { contentId: 4, version: 1 },
  ];
  const approved = { reviewId: 9, publicationId: 4, overflowed: false };

  it('sem sessão não chama o domínio nem revalida', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    expect(await approveBatchAction('exemplo-a', items)).toEqual({
      ok: false,
      message: 'Sessão inválida; entre de novo.',
    });
    expect(mocks.approveAndPublishBatch).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('a recusa do lote inteiro volta como mensagem e não revalida', async () => {
    mocks.approveAndPublishBatch.mockResolvedValue(forbidden);

    expect(await approveBatchAction('exemplo-a', items)).toEqual({
      ok: false,
      message: 'Sem permissão para content.publish',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('separa os que foram ao ar, os agendados (São Paulo, com o transbordo) e os que falharam', async () => {
    mocks.approveAndPublishBatch.mockResolvedValue({
      ok: true,
      value: [
        { ...items[0], ...approved, outcome: 'published', at: new Date() },
        {
          ...items[1],
          ...approved,
          outcome: 'scheduled',
          at: new Date('2026-11-13T13:00:00Z'),
          overflowed: true,
        },
        {
          ...items[2],
          outcome: 'failed',
          issues: [
            {
              code: 'review.batch_ineligible',
              message: 'O conteúdo 4 não pode ser aprovado em lote: tem 1 pendência(s)',
              path: [],
            },
          ],
        },
      ],
    });

    expect(await approveBatchAction('exemplo-a', items)).toEqual({
      ok: true,
      items: [
        { contentId: 1, outcome: 'published' },
        {
          contentId: 3,
          outcome: 'scheduled',
          at: '13/11/2026, 10:00 BRT',
          warning:
            'O dia pedido já tinha atingido o limite diário de publicações do site; a publicação foi para o próximo dia com vaga, no mesmo horário.',
        },
        {
          contentId: 4,
          outcome: 'failed',
          message: 'O conteúdo 4 não pode ser aprovado em lote: tem 1 pendência(s)',
        },
      ],
    });
    expect(mocks.approveAndPublishBatch).toHaveBeenCalledWith({}, revisor, 'exemplo-a', items);
    const paths = mocks.revalidatePath.mock.calls.map(([path]) => path as string);
    expect(paths).toContain('/sites/exemplo-a/revisao');
    expect(paths).toContain('/sites/exemplo-a/revisao/1');
    expect(paths).toContain('/sites/exemplo-a/conteudos/3');
    expect(paths.some((path) => path.endsWith('/4'))).toBe(false);
  });

  it('agendado sem transbordo não leva o aviso', async () => {
    mocks.approveAndPublishBatch.mockResolvedValue({
      ok: true,
      value: [
        { ...items[0], ...approved, outcome: 'scheduled', at: new Date('2026-11-13T13:00:00Z') },
      ],
    });

    expect(await approveBatchAction('exemplo-a', [items[0]!])).toEqual({
      ok: true,
      items: [{ contentId: 1, outcome: 'scheduled', at: '13/11/2026, 10:00 BRT' }],
    });
  });
});

describe('devolver ao editor na tela de revisão (#598)', () => {
  it('sem sessão não chama o domínio nem revalida', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    expect(await returnAction('exemplo-a', 1, 2, 'Corrija a fonte.')).toEqual({
      ok: false,
      message: 'Sessão inválida; entre de novo.',
      issues: [{ path: [], message: 'Sessão inválida; entre de novo.' }],
    });
    expect(mocks.returnVersion).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('a recusa do comentário vai ao campo; o resto, ao resumo; não revalida', async () => {
    mocks.returnVersion.mockResolvedValue({
      ok: false,
      issues: [
        { code: 'review.comment_required', message: 'Diga o que corrigir', path: ['comment'] },
        { code: 'review.not_in_review', message: 'A versão 2 não está em revisão', path: [] },
      ],
    });

    expect(await returnAction('exemplo-a', 1, 2, '')).toEqual({
      ok: false,
      message: 'Não foi possível devolver.',
      issues: [
        { path: ['comment'], message: 'Diga o que corrigir' },
        { path: [], message: 'A versão 2 não está em revisão' },
      ],
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('devolve a versão vista com o comentário e revalida a fila e a revisão', async () => {
    mocks.returnVersion.mockResolvedValue({ ok: true, value: { reviewId: 9 } });

    expect(await returnAction('exemplo-a', 1, 2, 'Corrija a fonte.')).toEqual({
      ok: true,
      message: 'Versão 2 devolvida ao editor.',
      next: 7,
    });
    expect(mocks.returnVersion).toHaveBeenCalledWith(
      {},
      revisor,
      'exemplo-a',
      1,
      2,
      'Corrija a fonte.',
      { autoCorrect: false },
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/revisao');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/revisao/1');
  });

  it('com a correção automática, a pede ao motor na devolução e diz isso na mensagem (workspace#172)', async () => {
    mocks.returnVersion.mockResolvedValue({ ok: true, value: { reviewId: 9, requestId: 3 } });

    expect(await returnAction('exemplo-a', 1, 2, 'Corrija a fonte.', true)).toEqual({
      ok: true,
      message: 'Versão 2 devolvida ao editor; a correção automática foi pedida.',
      next: 7,
    });
    expect(mocks.returnVersion).toHaveBeenCalledWith(
      {},
      revisor,
      'exemplo-a',
      1,
      2,
      'Corrija a fonte.',
      { autoCorrect: true },
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/revisao/1');
  });
});

describe('próximo da fila depois da decisão (workspace#90)', () => {
  const decisions = [
    ['só aprovar', mocks.approveVersion, () => approveAction('exemplo-a', 1, 2)],
    ['aprovar e publicar', mocks.approveAndPublish, () => approvePublishAction('exemplo-a', 1, 2)],
    [
      'aprovar e agendar',
      mocks.approveAndSchedule,
      () => approveScheduleAction('exemplo-a', 1, 2, '2026-11-20T13:00:00.000Z'),
    ],
    ['devolver', mocks.returnVersion, () => returnAction('exemplo-a', 1, 2, 'Corrija a fonte.')],
  ] as const;
  const approved = {
    ok: true,
    value: {
      reviewId: 9,
      publicationId: 4,
      overflowed: false,
      outcome: 'published',
      at: new Date('2026-11-12T13:00:00Z'),
    },
  };

  it.each(decisions)(
    '%s: devolve o próximo da fila sem o conteúdo decidido, lido na transação',
    async (_, domain, action) => {
      domain.mockResolvedValue(approved);

      expect(await action()).toMatchObject({ ok: true, next: 7 });
      expect(mocks.nextInReviewQueue).toHaveBeenCalledWith({}, revisor, 'exemplo-a', 1);
    },
  );

  it.each(decisions)('%s: com a fila vazia, o próximo é null', async (_, domain, action) => {
    domain.mockResolvedValue(approved);
    mocks.nextInReviewQueue.mockResolvedValue({ ok: true, value: null });

    expect(await action()).toMatchObject({ ok: true, next: null });
  });

  it.each(decisions)(
    '%s: recusa do domínio não traz próximo nem lê a fila',
    async (_, domain, action) => {
      domain.mockResolvedValue(forbidden);

      const result = await action();
      expect(result).toMatchObject({ ok: false });
      expect(result).not.toHaveProperty('next');
      expect(mocks.nextInReviewQueue).not.toHaveBeenCalled();
    },
  );

  it.each(decisions)(
    '%s: recusa ao ler o próximo desfaz a decisão e volta ao resumo',
    async (_, domain, action) => {
      domain.mockResolvedValue(approved);
      mocks.nextInReviewQueue.mockResolvedValue({
        ok: false,
        issues: [{ code: 'forbidden', message: 'Sem permissão para site.read', path: [] }],
      });

      expect(await action()).toMatchObject({
        ok: false,
        issues: [{ path: [], message: 'Sem permissão para site.read' }],
      });
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );
});

describe('marcar e desmarcar as confirmações na tela de revisão', () => {
  it('sem sessão não chama o domínio nem revalida', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });
    const refused = { ok: false, message: 'Sessão inválida; entre de novo.' };

    expect(await confirmAction('exemplo-a', 1, 2, 'valor_original', true)).toEqual(refused);
    expect(await confirmAllAction('exemplo-a', 1, 2, true)).toEqual(refused);
    expect(mocks.setConfirmation).not.toHaveBeenCalled();
    expect(mocks.setAllConfirmations).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('recusa do domínio volta como mensagem e não revalida', async () => {
    mocks.setConfirmation.mockResolvedValue(forbidden);
    mocks.setAllConfirmations.mockResolvedValue(forbidden);
    const refused = { ok: false, message: 'Sem permissão para content.publish' };

    expect(await confirmAction('exemplo-a', 1, 2, 'valor_original', false)).toEqual(refused);
    expect(await confirmAllAction('exemplo-a', 1, 2, false)).toEqual(refused);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('sucesso delega com a versão vista, devolve as chaves gravadas e revalida a revisão', async () => {
    mocks.setConfirmation.mockResolvedValue({ ok: true, value: { confirmed: ['valor_original'] } });
    mocks.setAllConfirmations.mockResolvedValue({ ok: true, value: { confirmed: [] } });

    expect(await confirmAction('exemplo-a', 1, 2, 'valor_original', true)).toEqual({
      ok: true,
      confirmed: ['valor_original'],
    });
    expect(mocks.setConfirmation).toHaveBeenCalledWith(
      {},
      revisor,
      'exemplo-a',
      1,
      2,
      'valor_original',
      true,
    );
    expect(await confirmAllAction('exemplo-a', 1, 2, false)).toEqual({ ok: true, confirmed: [] });
    expect(mocks.setAllConfirmations).toHaveBeenCalledWith({}, revisor, 'exemplo-a', 1, 2, false);
    expect(mocks.revalidatePath.mock.calls).toEqual([
      ['/sites/exemplo-a/revisao/1'],
      ['/sites/exemplo-a/revisao/1'],
    ]);
  });
});

describe('corrigir na revisão (#751)', () => {
  const input = { kind: 'artigo', title: 'Título corrigido' } as never;

  it('sem sessão não chama o domínio nem revalida', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    expect(await amendAction('exemplo-a', 1, 2, input)).toEqual({
      ok: false,
      message: 'Sessão inválida; entre de novo.',
      issues: [],
    });
    expect(mocks.amendInReview).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('recusa do domínio volta aos campos, como na edição, e não revalida', async () => {
    mocks.amendInReview.mockResolvedValue({
      ok: false,
      issues: [
        {
          code: 'review.not_in_review',
          message: 'A versão 2 não está em revisão',
          path: [],
        },
        { code: 'content.invalid', message: 'Obrigatório', path: ['blocks', 0, 'text'] },
      ],
    });

    expect(await amendAction('exemplo-a', 1, 2, input)).toEqual({
      ok: false,
      message: 'Não foi possível salvar o conteúdo.',
      issues: [
        { path: [], message: 'A versão 2 não está em revisão' },
        { path: ['blocks', 0, 'text'], message: 'Obrigatório' },
      ],
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('delega a versão vista com os recursos do site e revalida revisão e conteúdo', async () => {
    mocks.amendInReview.mockResolvedValue({ ok: true, value: { version: 3, created: true } });

    expect(await amendAction('exemplo-a', 1, 2, input)).toEqual({
      ok: true,
      message: 'Correção salva na versão 3.',
      id: 1,
    });
    expect(mocks.amendInReview).toHaveBeenCalledWith({}, revisor, 'exemplo-a', 1, 2, input, {
      release: 'r1',
    });
    expect(mocks.revalidatePath.mock.calls).toEqual([
      ['/sites/exemplo-a/revisao'],
      ['/sites/exemplo-a/revisao/1'],
      ['/sites/exemplo-a/conteudos/1'],
      ['/sites/exemplo-a/conteudos/1/editar'],
      ['/sites/exemplo-a/conteudos'],
    ]);
  });

  it('sem alteração avisa que nada mudou e não revalida', async () => {
    mocks.amendInReview.mockResolvedValue({ ok: true, value: { version: 2, created: false } });

    expect(await amendAction('exemplo-a', 1, 2, input)).toEqual({
      ok: true,
      message: 'Nenhuma alteração; a versão 2 continua em revisão.',
      id: 1,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('aceitar taxonomia sugerida (#1178)', () => {
  const suggestion = { kind: 'tag' as const, name: 'Café' };

  it('sem sessão não chama o domínio nem revalida', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    expect(await acceptSuggestionAction('exemplo-a', 1, 2, suggestion)).toEqual({
      ok: false,
      message: 'Sessão inválida; entre de novo.',
    });
    expect(mocks.acceptTaxonomySuggestion).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('chama o domínio com a versão vista e a sugestão, e revalida revisão e taxonomias', async () => {
    mocks.acceptTaxonomySuggestion.mockResolvedValue({
      ok: true,
      value: { taxonomyId: 4, created: true, version: 3 },
    });

    expect(await acceptSuggestionAction('exemplo-a', 1, 2, suggestion)).toEqual({
      ok: true,
      message: 'Tag “Café” criada e aplicada na versão 3.',
    });
    expect(mocks.acceptTaxonomySuggestion).toHaveBeenCalledWith(
      {},
      revisor,
      'exemplo-a',
      1,
      2,
      suggestion,
      { release: 'r1' },
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/revisao/1');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/taxonomias');
  });

  it('taxonomia existente: diz que só aplicou e não revalida as taxonomias', async () => {
    mocks.acceptTaxonomySuggestion.mockResolvedValue({
      ok: true,
      value: { taxonomyId: 2, created: false, version: 3 },
    });

    expect(await acceptSuggestionAction('exemplo-a', 1, 2, suggestion)).toEqual({
      ok: true,
      message: 'Tag “Café” já existia e foi aplicada na versão 3.',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalledWith('/sites/exemplo-a/taxonomias');
  });

  it('recusa do domínio volta como mensagem e não revalida', async () => {
    mocks.acceptTaxonomySuggestion.mockResolvedValue({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para content.amend', path: [] }],
    });

    expect(await acceptSuggestionAction('exemplo-a', 1, 2, suggestion)).toEqual({
      ok: false,
      message: 'Sem permissão para content.amend',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
