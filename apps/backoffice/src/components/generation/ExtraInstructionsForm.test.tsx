// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import { toast } from '@/components/ui/toast';

import { ExtraInstructionsForm } from './ExtraInstructionsForm.tsx';

// Instruções extras: um campo por tipo com o teto na ajuda, todos os tipos vão à ação (o vazio
// ausente, que o domínio apaga) e a recusa do domínio volta no campo do tipo.

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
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

const EMPTY = { article: '', author: '', taxonomy: '', policies: '', seo: '' };

const ok = () => Promise.resolve<EntityFormResult>({ ok: true, message: 'Instruções salvas.' });

function renderForm(
  action: (value: unknown) => Promise<EntityFormResult>,
  defaultValues: Partial<typeof EMPTY> = {},
) {
  render(
    <ExtraInstructionsForm
      defaultValues={{ ...EMPTY, ...defaultValues }}
      backHref="/sites/exemplo-a"
      action={action}
    />,
  );
}

const field = (label: string) => screen.getByRole('textbox', { name: label });

describe('formulário das instruções extras', () => {
  it('tem um campo por tipo, na ordem, cada um com o teto na ajuda', () => {
    renderForm(vi.fn(ok));

    const labels = [
      'Artigo',
      'Autor',
      'Categorias e tags',
      'Políticas e páginas institucionais',
      'SEO',
    ];
    expect(screen.getAllByRole('textbox')).toEqual(labels.map(field));
    for (const label of labels) {
      const hintId = field(label).getAttribute('aria-describedby') ?? '';
      const hint = hintId
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
      expect(hint).toContain('Até 4.000 caracteres.');
    }
  });

  it('parte do salvo e envia os cinco; o esvaziado vai ausente', async () => {
    const user = userEvent.setup();
    const action = vi.fn(ok);
    renderForm(action, { article: 'Frases curtas.', seo: 'Título com a palavra-chave.' });

    expect((field('Artigo') as HTMLTextAreaElement).value).toBe('Frases curtas.');
    await user.clear(field('SEO'));
    await user.type(field('Autor'), 'Bio em terceira pessoa.');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(action).toHaveBeenCalled());
    expect(action).toHaveBeenCalledWith({
      article: 'Frases curtas.',
      author: 'Bio em terceira pessoa.',
      taxonomy: undefined,
      policies: undefined,
      seo: undefined,
    });
    expect(router.refresh).toHaveBeenCalled();
  });

  it('a recusa do domínio volta no campo do tipo', async () => {
    const user = userEvent.setup();
    const action = vi.fn(() =>
      Promise.resolve<EntityFormResult>({
        ok: false,
        message: 'Não foi possível salvar.',
        issues: [{ path: ['policies'], message: 'Use até 4000 caracteres' }],
      }),
    );
    renderForm(action, { policies: 'Texto.' });

    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() =>
      expect(field('Políticas e páginas institucionais').getAttribute('aria-invalid')).toBe('true'),
    );
    expect(screen.getAllByText('Use até 4000 caracteres')).not.toHaveLength(0);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('texto acima do teto é recusado no campo, sem chamar a ação', async () => {
    const user = userEvent.setup();
    const action = vi.fn(ok);
    renderForm(action, { taxonomy: 'a'.repeat(4001) });

    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() =>
      expect(field('Categorias e tags').getAttribute('aria-invalid')).toBe('true'),
    );
    expect(screen.getAllByText('Use até 4.000 caracteres')).not.toHaveLength(0);
    expect(action).not.toHaveBeenCalled();
  });
});
