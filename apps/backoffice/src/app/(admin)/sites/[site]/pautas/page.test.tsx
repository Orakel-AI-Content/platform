import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BriefForm } from '@/components/briefs/BriefForm';
import { BriefSuggestions } from '@/components/briefs/BriefSuggestions';
import { BriefsTable } from '@/components/briefs/BriefsTable';
import { ListHeader } from '@/components/shared/PageHeader';
import ButtonLink from '@/components/ui/Button/ButtonLink';

// Tela Pautas (workspace#169): a fila do site da URL, com o nome do autor; "Nova pauta" e as
// ações só com content.write. A edição parte da pauta que aguarda; a que não aguarda é 404.

const state = vi.hoisted(() => ({
  canWrite: true,
  briefs: [] as unknown[],
  list: vi.fn(),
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
}));
vi.mock('./suggestion-actions.ts', () => ({
  suggestBriefsAction: vi.fn(),
  approveBriefSuggestionsAction: vi.fn(),
}));
vi.mock('@/domain/briefs/briefs.ts', () => ({
  listBriefs: state.list,
  isWaiting: (brief: { productionId: string | null; discardedAt: Date | null }) =>
    brief.productionId === null && brief.discardedAt === null,
}));

const { default: BriefsPage } = await import('./page.tsx');
const { default: EditBriefPage } = await import('./[id]/page.tsx');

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

beforeEach(() => {
  state.canWrite = true;
  state.briefs = [brief(1, 'Café coado', 5), brief(2, 'Moagem', 3)];
  state.list.mockReset();
  state.list.mockImplementation(() => Promise.resolve({ ok: true, value: state.briefs }));
  state.notFound.mockClear();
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

  it('só com site.read, a fila sem "Nova pauta" e sem ações', async () => {
    state.canWrite = false;
    const tree = await render();

    expect(find(tree, ListHeader)?.props.action).toBeUndefined();
    expect(find(tree, BriefSuggestions)).toBeUndefined();
    expect(find(tree, BriefsTable)?.props.canWrite).toBe(false);
    expect(find(tree, BriefsTable)?.props.emptyAction).toBeUndefined();
  });
});

describe('edição da pauta', () => {
  const render = (id: string) =>
    EditBriefPage({ params: Promise.resolve({ site: 'exemplo-a', id }) });

  it('parte do tema e do autor da pauta', async () => {
    const form = find(await render('2'), BriefForm);

    expect(form?.props.mode).toBe('edit');
    expect(form?.props.defaultValues).toEqual({ topic: 'Moagem', authorId: 3 });
  });

  it('pauta que já não aguarda é 404', async () => {
    state.briefs = [brief(2, 'Moagem', 3, 'prod-1')];

    await expect(render('2')).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('sem content.write, a tela de sem permissão', async () => {
    state.canWrite = false;

    expect(await render('2')).toBe('sem-permissao');
  });
});
