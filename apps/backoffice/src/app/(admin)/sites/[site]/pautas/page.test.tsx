import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BriefAttachments } from '@/components/briefs/BriefAttachments';
import { BriefForm } from '@/components/briefs/BriefForm';
import { BriefsTable } from '@/components/briefs/BriefsTable';
import { ListHeader } from '@/components/shared/PageHeader';

// Tela Pautas (workspace#169): a fila do site da URL, com o nome do autor; "Nova pauta" e as
// ações só com content.write. A página da pauta abre em qualquer situação: na que aguarda, com
// content.write, a edição e os anexos com ações; nas demais, ou só com site.read, a leitura.

const state = vi.hoisted(() => ({
  canWrite: true,
  briefs: [] as unknown[],
  list: vi.fn(),
  attachments: vi.fn(),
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
  addBriefAttachmentAction: vi.fn(),
  removeBriefAttachmentAction: vi.fn(),
}));
vi.mock('@/domain/briefs/attachments.ts', () => ({ listBriefAttachments: state.attachments }));
vi.mock('@/domain/briefs/briefs.ts', () => ({
  listBriefs: state.list,
  isWaiting: (brief: { productionId: string | null; discardedAt: Date | null }) =>
    brief.productionId === null && brief.discardedAt === null,
}));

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
});

describe('lista de pautas', () => {
  const render = (site = 'exemplo-a') => BriefsPage({ params: Promise.resolve({ site }) });

  it('lê a fila do site da URL e mostra o nome do autor, na ordem', async () => {
    const table = find(await render('exemplo-b'), BriefsTable);

    expect(state.list.mock.calls[0]?.[2]).toBe('exemplo-b');
    expect(table?.props.rows).toEqual([
      { id: 1, topic: 'Café coado', authorName: 'Bruno Lima', waiting: true },
      { id: 2, topic: 'Moagem', authorName: 'Ana Souza', waiting: true },
    ]);
    expect(table?.props.canWrite).toBe(true);
  });

  it('com content.write, "Nova pauta" no cabeçalho e no estado vazio', async () => {
    const tree = await render();
    const action = find(tree, ListHeader)?.props.action as ReactElement<{ href: string }>;

    expect(action.props.href).toBe('/sites/exemplo-a/pautas/nova');
    expect(find(tree, BriefsTable)?.props.emptyAction).toBe(action);
  });

  it('só com site.read, a fila sem "Nova pauta" e sem ações', async () => {
    state.canWrite = false;
    const tree = await render();

    expect(find(tree, ListHeader)?.props.action).toBeUndefined();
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
