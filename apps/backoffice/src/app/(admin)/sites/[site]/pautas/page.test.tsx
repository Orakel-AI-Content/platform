import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BriefAttachments } from '@/components/briefs/BriefAttachments';
import { BriefForm } from '@/components/briefs/BriefForm';
import { BriefProgress } from '@/components/briefs/BriefProgress';
import { BriefSuggestions } from '@/components/briefs/BriefSuggestions';
import { BriefsTable } from '@/components/briefs/BriefsTable';
import { DailyGenerationCard } from '@/components/briefs/DailyGenerationCard';
import { ProduceNewBrief } from '@/components/briefs/ProduceNewBrief';
import { ListHeader } from '@/components/shared/PageHeader';
import ButtonLink from '@/components/ui/Button/ButtonLink';
import Alert from '@/components/ui/Alert';

// Tela Pautas (workspace#169): a fila do site da URL, com o nome do autor; "Nova pauta" e as
// ações só com content.write. A página da pauta abre em qualquer situação: na que aguarda, com
// content.write, a edição e os anexos com ações; nas demais, ou só com site.read, a leitura.
// Disparo avulso (workspace#170, R4): "Produzir tema novo" no cabeçalho e "Produzir agora" na
// fila, com o aviso do teto quando a fila de revisão chegou ao teto do ritmo. Cartão "Geração
// diária" (workspace#170, R1 e R3): ritmo e última rodada do site, com as ações só com content.write.

const state = vi.hoisted(() => ({
  canWrite: true,
  briefs: [] as unknown[],
  list: vi.fn(),
  attachments: vi.fn(),
  queue: vi.fn(),
  reading: vi.fn(),
  env: {},
  progress: vi.fn(),
  reviewQueues: {},
  reviewQueueLimit: 5,
  lastRound: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('next/navigation', () => ({ notFound: state.notFound }));
vi.mock('../editorial-page.tsx', () => ({
  sitePageContext: (siteId: string) =>
    Promise.resolve({
      ok: true,
      value: {
        actor: { email: 'pessoa@orakel.local', roles: ['editor'] },
        db: {},
        site: { id: siteId, name: 'Exemplo A' },
        canWrite: state.canWrite,
      },
    }),
  readAuthors: () =>
    Promise.resolve({
      ok: true,
      value: [
        { id: 3, name: 'Ana Souza' },
        { id: 5, name: 'Bruno Lima' },
      ],
    }),
  noWrite: () => 'sem-permissao',
}));
vi.mock('./actions.ts', () => ({
  createBriefAction: vi.fn(),
  updateBriefAction: vi.fn(),
  deleteBriefAction: vi.fn(),
  reorderBriefsAction: vi.fn(),
  produceBriefAction: vi.fn(),
  produceNewBriefAction: vi.fn(),
  retryBriefAction: vi.fn(),
  discardBriefAction: vi.fn(),
  addBriefAttachmentAction: vi.fn(),
  removeBriefAttachmentAction: vi.fn(),
}));
vi.mock('@/domain/briefs/attachments.ts', () => ({ listBriefAttachments: state.attachments }));
vi.mock('./pace-actions.ts', () => ({
  savePaceAction: vi.fn(),
  setGenerationPausedAction: vi.fn(),
}));
vi.mock('@/domain/briefs/daily-round.ts', () => ({ getLastRound: state.lastRound }));
vi.mock('./suggestion-actions.ts', () => ({
  suggestBriefsAction: vi.fn(),
  approveBriefSuggestionsAction: vi.fn(),
}));
vi.mock('@/domain/briefs/briefs.ts', () => ({
  listBriefs: state.list,
  isWaiting: (brief: { productionId: string | null; discardedAt: Date | null }) =>
    brief.productionId === null && brief.discardedAt === null,
}));

vi.mock('@/domain/briefs/pace.ts', () => ({
  getPace: () =>
    Promise.resolve({
      ok: true,
      value: { dailyCount: 1, reviewQueueLimit: state.reviewQueueLimit, paused: true },
    }),
}));
vi.mock('@/domain/content/contents.ts', () => ({
  countReviewQueues: () => Promise.resolve({ ok: true, value: state.reviewQueues }),
}));
vi.mock('@/domain/briefs/brief-state.ts', () => ({
  listBriefQueue: state.queue,
  readBriefProgress: state.reading,
}));
vi.mock('@/domain/generator/client.ts', () => ({ getProductionProgress: state.progress }));
vi.mock('@/env.ts', () => ({ getEnv: () => state.env }));

const { default: BriefsPage } = await import('./page.tsx');
const { default: BriefPage } = await import('./[id]/page.tsx');

function find(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const found = find(child, type);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === type) return node as ReactElement<Record<string, unknown>>;
  return find(node.props.children, type);
}

const brief = (
  id: number,
  topic: string,
  authorId: number,
  productionId: string | null = null,
) => ({
  id,
  topic,
  authorId,
  productionId,
  discardedAt: null,
});

const ATTACHMENTS = [
  {
    id: 7,
    kind: 'reference',
    value: 'Texto',
    fileName: 'notas.md',
    createdBy: 'pessoa@orakel.local',
    createdAt: new Date(0),
  },
];

beforeEach(() => {
  state.canWrite = true;
  state.briefs = [brief(1, 'Café coado', 5), brief(2, 'Moagem', 3)];
  state.list.mockReset();
  state.list.mockImplementation(() => Promise.resolve({ ok: true, value: state.briefs }));
  state.notFound.mockClear();
  state.attachments.mockReset();
  state.attachments.mockResolvedValue({ ok: true, value: ATTACHMENTS });
  state.env = {};
  state.reviewQueues = {};
  state.reviewQueueLimit = 5;
  state.progress.mockReset();
  state.lastRound.mockReset();
  state.lastRound.mockResolvedValue({
    ok: true,
    value: { day: '2026-12-05', result: 'teto', dispatchedCount: 0 },
  });
  state.reading.mockReset();
  state.reading.mockResolvedValue(null);
  state.queue.mockReset();
  state.queue.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: {
        briefs: state.briefs.map((b) => ({ ...(b as object), situation: { state: 'aguardando' } })),
        progressUnavailable: false,
      },
    }),
  );
});

describe('lista de pautas', () => {
  const render = (site = 'exemplo-a') => BriefsPage({ params: Promise.resolve({ site }) });

  it('lê a fila do site da URL e mostra o nome do autor, na ordem', async () => {
    const table = find(await render('exemplo-b'), BriefsTable);

    expect(state.queue.mock.calls[0]?.[2]).toBe('exemplo-b');
    expect(table?.props.rows).toEqual([
      {
        id: 1,
        topic: 'Café coado',
        authorName: 'Bruno Lima',
        waiting: true,
        situation: { state: 'aguardando' },
      },
      {
        id: 2,
        topic: 'Moagem',
        authorName: 'Ana Souza',
        waiting: true,
        situation: { state: 'aguardando' },
      },
    ]);
    expect(table?.props.canWrite).toBe(true);
  });

  it('passa a situação de cada pauta e, sem o motor configurado, nenhum leitor', async () => {
    state.queue.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        value: {
          briefs: [
            {
              ...brief(1, 'Café coado', 5, 'prod-1'),
              situation: { state: 'entregue', contentId: 42 },
            },
          ],
          progressUnavailable: false,
        },
      }),
    );
    const tree = await render();

    expect(state.queue.mock.calls[0]?.[3]).toBeNull();
    expect(find(tree, BriefsTable)?.props.rows).toEqual([
      expect.objectContaining({ waiting: false, situation: { state: 'entregue', contentId: 42 } }),
    ]);
    expect(find(tree, Alert)).toBeUndefined();
  });

  it('com o motor configurado, o leitor pergunta o andamento da produção', async () => {
    state.env = { GENERATOR_SERVICE_URL: 'http://motor.local', GENERATOR_SERVICE_TOKEN: 't' };
    await render();
    const read = state.queue.mock.calls[0]?.[3] as (id: string) => Promise<unknown>;

    await read('prod-1');
    expect(state.progress).toHaveBeenCalledWith(
      { baseUrl: 'http://motor.local', token: 't' },
      'prod-1',
    );
  });

  it('com o andamento indisponível, avisa acima da fila', async () => {
    state.queue.mockImplementation(() =>
      Promise.resolve({ ok: true, value: { briefs: [], progressUnavailable: true } }),
    );
    const alert = find(await render(), Alert);

    expect(alert?.props.title).toBe('Andamento indisponível');
  });

  it('com content.write, "Nova pauta" no cabeçalho e no estado vazio', async () => {
    const tree = await render();
    const header = find(tree, ListHeader)?.props.action as ReactNode;
    const create = find(header, ButtonLink) as ReactElement<{ href: string }>;

    expect(create.props.href).toBe('/sites/exemplo-a/pautas/nova');
    expect(find(tree, BriefsTable)?.props.emptyAction).toBe(create);
  });

  it('com content.write, "Sugerir pautas" no cabeçalho, com o site e os autores', async () => {
    const tree = await render();
    const suggestions = find(find(tree, ListHeader)?.props.action as ReactNode, BriefSuggestions);

    expect(suggestions?.props.siteId).toBe('exemplo-a');
    expect(suggestions?.props.authors).toEqual([
      { id: 3, label: 'Ana Souza' },
      { id: 5, label: 'Bruno Lima' },
    ]);
  });

  it('com content.write, "Produzir tema novo" no cabeçalho, com o site e os autores', async () => {
    const tree = await render();
    const produce = find(find(tree, ListHeader)?.props.action as ReactNode, ProduceNewBrief);

    expect(produce?.props.siteId).toBe('exemplo-a');
    expect(produce?.props.authors).toEqual([
      { id: 3, label: 'Ana Souza' },
      { id: 5, label: 'Bruno Lima' },
    ]);
    expect(produce?.props.atCeiling).toBe(false);
    expect(find(tree, BriefsTable)?.props.atCeiling).toBe(false);
  });

  it('com a fila de revisão do site no teto, os dois disparos avisam, mesmo com a geração pausada', async () => {
    state.reviewQueues = { 'exemplo-a': 5, 'exemplo-b': 0 };
    const tree = await render();

    expect(
      find(find(tree, ListHeader)?.props.action as ReactNode, ProduceNewBrief)?.props.atCeiling,
    ).toBe(true);
    expect(find(tree, BriefsTable)?.props.atCeiling).toBe(true);
  });

  it('abaixo do teto, sem aviso (a fila de outro site não conta)', async () => {
    state.reviewQueues = { 'exemplo-a': 4, 'exemplo-b': 9 };
    const tree = await render();

    expect(find(tree, BriefsTable)?.props.atCeiling).toBe(false);
  });

  it('o cartão "Geração diária" recebe o ritmo e a última rodada do site, com as ações', async () => {
    const card = find(await render('exemplo-b'), DailyGenerationCard);

    expect(state.lastRound).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'exemplo-b');
    expect(card?.props).toMatchObject({
      pace: { dailyCount: 1, reviewQueueLimit: 5, paused: true },
      lastRound: { day: '2026-12-05', result: 'teto', dispatchedCount: 0 },
      canWrite: true,
    });
    const actions = card?.props.actions as Record<string, unknown> | undefined;
    expect(typeof actions?.save).toBe('function');
    expect(typeof actions?.setPaused).toBe('function');
  });

  it('só com site.read, o cartão "Geração diária" sem ações', async () => {
    state.canWrite = false;
    const card = find(await render(), DailyGenerationCard);

    expect(card?.props.canWrite).toBe(false);
    expect(card?.props.actions).toBeUndefined();
  });

  it('só com site.read, a fila sem "Nova pauta" e sem ações', async () => {
    state.canWrite = false;
    const tree = await render();

    expect(find(tree, ListHeader)?.props.action).toBeUndefined();
    expect(find(tree, BriefSuggestions)).toBeUndefined();
    expect(find(tree, ProduceNewBrief)).toBeUndefined();
    expect(find(tree, BriefsTable)?.props.canWrite).toBe(false);
    expect(find(tree, BriefsTable)?.props.emptyAction).toBeUndefined();
  });
});

describe('página da pauta', () => {
  const render = (id: string) => BriefPage({ params: Promise.resolve({ site: 'exemplo-a', id }) });

  it('na que aguarda, com content.write, a edição e os anexos com ações', async () => {
    const tree = await render('2');
    const form = find(tree, BriefForm);
    const attachments = find(tree, BriefAttachments);

    expect(form?.props.mode).toBe('edit');
    expect(form?.props.defaultValues).toEqual({ topic: 'Moagem', authorId: 3 });
    expect(state.attachments.mock.calls[0]?.slice(2)).toEqual(['exemplo-a', 2]);
    expect(attachments?.props.canEdit).toBe(true);
    expect(attachments?.props.attachments).toEqual([
      { id: 7, kind: 'reference', value: 'Texto', fileName: 'notas.md' },
    ]);
  });

  it('na que já tem produção, os anexos sem ações e sem a edição', async () => {
    state.briefs = [brief(2, 'Moagem', 3, 'prod-1')];
    const tree = await render('2');

    expect(find(tree, BriefForm)).toBeUndefined();
    expect(find(tree, BriefAttachments)?.props.canEdit).toBe(false);
    expect(find(tree, BriefAttachments)?.props.attachments).toHaveLength(1);
  });

  it('sem produção, nenhum cartão "Andamento"', async () => {
    const tree = await render('2');

    expect(state.reading.mock.calls[0]?.[1]).toMatchObject({ id: 2 });
    expect(find(tree, BriefProgress)).toBeUndefined();
  });

  it('com produção, o cartão "Andamento" recebe o andamento lido e o motivo gravado', async () => {
    state.briefs = [{ ...brief(2, 'Moagem', 3, 'prod-1'), stopReason: 'stalled' }];
    const progress = { status: 'stopped' };
    state.reading.mockResolvedValue({ situation: { state: 'parada' }, progress });
    const tree = await render('2');

    expect(find(tree, BriefProgress)?.props).toEqual({ progress, stopReason: 'stalled' });
  });

  it('o andamento da pauta é lido com o mesmo leitor do motor que a fila usa', async () => {
    state.env = { GENERATOR_SERVICE_URL: 'http://motor.local', GENERATOR_SERVICE_TOKEN: 't' };
    await render('2');
    const read = state.reading.mock.calls[0]?.[2] as (id: string) => Promise<unknown>;
    await read('prod-1');

    expect(state.progress).toHaveBeenCalledWith(
      { baseUrl: 'http://motor.local', token: 't' },
      'prod-1',
    );
  });

  it('sem o motor configurado, o andamento da pauta é lido sem leitor', async () => {
    await render('2');

    expect(state.reading.mock.calls[0]?.[2]).toBeNull();
  });

  it('só com site.read, os anexos sem ações e sem a edição', async () => {
    state.canWrite = false;
    const tree = await render('2');

    expect(find(tree, BriefForm)).toBeUndefined();
    expect(find(tree, BriefAttachments)?.props.canEdit).toBe(false);
  });

  it('pauta que não existe é 404', async () => {
    await expect(render('9')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(state.attachments).not.toHaveBeenCalled();
  });
});
