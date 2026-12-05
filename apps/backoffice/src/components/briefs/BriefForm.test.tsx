// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import { toast } from '@/components/ui/toast';
import { fieldLabel } from '@/test/fieldLabel.ts';

import { BriefForm, type BriefFormValues } from './BriefForm.tsx';

// Formulário da pauta: tema e autor vão para a ação; ao salvar, volta para a fila; a recusa do
// domínio volta no campo; sem autores no site, o aviso com o link para cadastrar.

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

const AUTHORS = [
  { id: 3, label: 'Ana Souza' },
  { id: 5, label: 'Bruno Lima' },
];

const EMPTY: BriefFormValues = { topic: '', authorId: undefined };

const ok = () =>
  vi.fn(() => Promise.resolve<EntityFormResult>({ ok: true, message: 'Pauta salva.' }));

function renderForm(
  action: (value: unknown) => Promise<EntityFormResult>,
  options: { mode?: 'create' | 'edit'; authors?: typeof AUTHORS; values?: BriefFormValues } = {},
) {
  render(
    <BriefForm
      mode={options.mode ?? 'create'}
      siteId="exemplo-a"
      authors={options.authors ?? AUTHORS}
      defaultValues={options.values ?? EMPTY}
      action={action}
    />,
  );
}

const topic = () => screen.getByLabelText<HTMLInputElement>(fieldLabel('Tema'));

describe('formulário da pauta', () => {
  it('cadastra com tema e autor e volta para a fila', async () => {
    const user = userEvent.setup();
    const action = ok();
    renderForm(action);

    await user.type(topic(), 'Café coado em casa');
    await user.click(screen.getByRole('combobox', { name: fieldLabel('Autor') }));
    await user.click(await screen.findByText('Bruno Lima'));
    await user.click(screen.getByRole('button', { name: 'Criar' }));

    await waitFor(() =>
      expect(action).toHaveBeenCalledWith({ topic: 'Café coado em casa', authorId: 5 }),
    );
    expect(router.push).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('na edição, parte do salvo e envia com "Salvar"', async () => {
    const user = userEvent.setup();
    const action = ok();
    renderForm(action, { mode: 'edit', values: { topic: 'Moagem', authorId: 3 } });

    expect(topic().value).toBe('Moagem');
    expect(screen.getByRole('link', { name: 'Voltar' }).getAttribute('href')).toBe(
      '/sites/exemplo-a/pautas',
    );
    await user.type(topic(), ' fina');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(action).toHaveBeenCalledWith({ topic: 'Moagem fina', authorId: 3 }));
  });

  it('tema vazio e autor sem escolha são recusados nos campos, sem chamar a ação', async () => {
    const user = userEvent.setup();
    const action = ok();
    renderForm(action);

    await user.click(screen.getByRole('button', { name: 'Criar' }));

    await waitFor(() => expect(topic().getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getAllByText('Escolha o autor').length).toBeGreaterThan(0);
    expect(action).not.toHaveBeenCalled();
  });

  it('a recusa do domínio volta no campo, sem sair da tela', async () => {
    const user = userEvent.setup();
    const action = vi.fn(() =>
      Promise.resolve<EntityFormResult>({
        ok: false,
        message: 'Não foi possível cadastrar a pauta.',
        issues: [{ path: ['authorId'], message: 'O autor não existe neste site' }],
      }),
    );
    renderForm(action, { authors: [AUTHORS[0]!] });

    await user.type(topic(), 'Chá');
    await user.click(screen.getByRole('button', { name: 'Criar' }));

    await waitFor(() =>
      expect(screen.getAllByText('O autor não existe neste site').length).toBeGreaterThan(0),
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it('sem autores no site, o aviso com o link para Autores no lugar do formulário', () => {
    renderForm(ok(), { authors: [] });

    expect(screen.getByRole('link', { name: 'Autores' }).getAttribute('href')).toBe(
      '/sites/exemplo-a/autores',
    );
    expect(screen.queryByRole('button', { name: 'Criar' })).toBeNull();
  });
});
