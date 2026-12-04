import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ExtraInstructionsForm } from '@/components/generation/ExtraInstructionsForm';

// Instruções extras (workspace#166): só com content.write, o formulário parte das instruções
// salvas do site da URL (tipo sem instrução vazio) e a página avisa como elas valem.

const state = vi.hoisted(() => ({
  canWrite: true,
  saved: {},
  read: vi.fn(),
}));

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
  noWrite: () => 'sem-permissao',
}));
vi.mock('../editorial-actions.ts', () => ({ saveExtraInstructionsAction: vi.fn() }));
vi.mock('@/domain/generation/extra-instructions.ts', () => ({
  EXTRA_INSTRUCTION_KINDS: ['article', 'author', 'taxonomy', 'policies', 'seo'],
  getExtraInstructions: state.read,
}));

const { default: ExtraInstructionsPage } = await import('./page.tsx');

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

/** Texto de todos os `<p>` da árvore. */
function paragraphs(node: ReactNode): string[] {
  if (Array.isArray(node)) return (node as ReactNode[]).flatMap(paragraphs);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  if (node.type === 'p') {
    const { children } = node.props;
    return [typeof children === 'string' ? children : ''];
  }
  return paragraphs(node.props.children);
}

const render = (site = 'exemplo-a') => ExtraInstructionsPage({ params: Promise.resolve({ site }) });

describe('página das instruções extras', () => {
  beforeEach(() => {
    state.canWrite = true;
    state.saved = {};
    state.read.mockReset();
    state.read.mockImplementation(() => Promise.resolve({ ok: true, value: state.saved }));
  });

  it('sem content.write mostra a tela de sem permissão e não lê as instruções', async () => {
    state.canWrite = false;
    expect(await render()).toBe('sem-permissao');
    expect(state.read).not.toHaveBeenCalled();
  });

  it('o formulário parte das instruções salvas do site da URL; tipo sem instrução, vazio', async () => {
    state.saved = { article: { body: 'Frases curtas.' }, seo: { body: 'Palavra-chave.' } };
    const form = find(await render('exemplo-b'), ExtraInstructionsForm);

    expect(state.read.mock.calls[0]?.[2]).toBe('exemplo-b');
    expect(form?.props).toMatchObject({
      backHref: '/sites/exemplo-b',
      defaultValues: {
        article: 'Frases curtas.',
        author: '',
        taxonomy: '',
        policies: '',
        seo: 'Palavra-chave.',
      },
    });
  });

  it('avisa que as instruções se somam às de base e valem a partir da próxima geração', async () => {
    const text = paragraphs(await render())
      .join(' ')
      .replace(/\s+/g, ' ');
    expect(text).toContain('se somam às instruções de base');
    expect(text).toContain('valem a partir da próxima geração');
  });
});
