// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { toast } from '@/components/ui/toast';
import { fieldLabel } from '@/test/fieldLabel.ts';

import { ProduceNewBrief, type NewBriefProductionResult } from './ProduceNewBrief.tsx';

// "Produzir tema novo": tema e autor vão para a ação, que cadastra e dispara; no teto, o aviso;
// recusa do cadastro fica no diálogo; recusa do disparo (pauta já cadastrada) fecha o diálogo e
// mostra o motivo junto do botão; sem autores, o aviso com o link para cadastrar.

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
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

const AUTHORS = [
  { id: 3, label: 'Ana Souza' },
  { id: 5, label: 'Bruno Lima' },
];

const returning = (result: NewBriefProductionResult) => vi.fn(() => Promise.resolve(result));

const OK: NewBriefProductionResult = {
  ok: true,
  message: 'Pauta cadastrada e produção disparada.',
};

function renderButton(
  action: (value: { topic: string; authorId: number }) => Promise<NewBriefProductionResult>,
  options: { authors?: typeof AUTHORS; atCeiling?: boolean } = {},
) {
  render(
    <ProduceNewBrief
      siteId="exemplo-a"
      authors={options.authors ?? AUTHORS}
      atCeiling={options.atCeiling ?? false}
      action={action}
    />,
  );
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Produzir tema novo' }));
  return screen.findByRole('dialog');
}

async function fill(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  await user.type(within(dialog).getByLabelText(fieldLabel('Tema')), 'Café coado em casa');
  await user.click(within(dialog).getByRole('combobox', { name: fieldLabel('Autor') }));
  await user.click(await screen.findByText('Bruno Lima'));
}

describe('produzir tema novo', () => {
  it('manda tema e autor para a ação, fecha o diálogo e recarrega a fila', async () => {
    const user = userEvent.setup();
    const action = returning(OK);
    renderButton(action);

    const dialog = await openDialog(user);
    expect(dialog.textContent).not.toContain('fila de revisão do site está no teto');
    await fill(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Produzir' }));

    await waitFor(() =>
      expect(action).toHaveBeenCalledWith({ topic: 'Café coado em casa', authorId: 5 }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.refresh).toHaveBeenCalled();
  });

  it('com a fila de revisão no teto, o diálogo avisa e produzir dispara mesmo assim', async () => {
    const user = userEvent.setup();
    const action = returning(OK);
    renderButton(action, { atCeiling: true });

    const dialog = await openDialog(user);
    expect(dialog.textContent).toContain('A fila de revisão do site está no teto');
    await fill(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Produzir' }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
  });

  it('sem tema nem autor, mostra o erro nos campos sem chamar a ação', async () => {
    const user = userEvent.setup();
    const action = returning(OK);
    renderButton(action);

    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole('button', { name: 'Produzir' }));

    expect(await within(dialog).findByText('Informe o tema')).toBeTruthy();
    expect(within(dialog).getByText('Escolha o autor')).toBeTruthy();
    expect(action).not.toHaveBeenCalled();
  });

  it('recusa do cadastro volta no campo, com o diálogo aberto', async () => {
    const user = userEvent.setup();
    const action = returning({
      ok: false,
      message: 'Não foi possível cadastrar a pauta.',
      issues: [{ path: ['authorId'], message: 'O autor não é deste site' }],
    });
    renderButton(action);

    const dialog = await openDialog(user);
    await fill(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Produzir' }));

    expect(await within(dialog).findByText('O autor não é deste site')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('falha do motor com a pauta cadastrada: fecha o diálogo e mostra o motivo', async () => {
    const user = userEvent.setup();
    const message =
      'A pauta foi cadastrada e continua aguardando na fila, mas a produção não foi disparada: O motor não respondeu';
    const action = returning({ ok: false, created: true, message, issues: [] });
    renderButton(action);

    const dialog = await openDialog(user);
    await fill(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Produzir' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(router.refresh).toHaveBeenCalled();
  });

  it('sem autores no site, o aviso com o link para cadastrar', async () => {
    const user = userEvent.setup();
    renderButton(returning(OK), { authors: [] });

    const dialog = await openDialog(user);

    expect(within(dialog).getByRole('link', { name: 'Autores' }).getAttribute('href')).toBe(
      '/sites/exemplo-a/autores',
    );
    expect(within(dialog).queryByRole('button', { name: 'Produzir' })).toBeNull();
  });
});
