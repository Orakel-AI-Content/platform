// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import { toast } from '@/components/ui/toast';

import { SiteProfileForm } from './SiteProfileForm.tsx';

// Perfil do site: uma âncora por seção (o id do contrato), a ficha de fatos sem ação de IA,
// todos os campos vão à ação e a recusa do domínio volta no campo, inclusive a da ficha inteira.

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

const EMPTY = {
  description: '',
  themeAudience: '',
  editorialStyle: '',
  seo: '',
  monetization: '',
  visualStyle: '',
  factResponsible: '',
  factContact: '',
  factServices: '',
};

const ok = () => Promise.resolve<EntityFormResult>({ ok: true, message: 'Perfil salvo.' });

function renderForm(
  action: (value: unknown) => Promise<EntityFormResult>,
  defaultValues: Partial<typeof EMPTY> = {},
) {
  render(
    <SiteProfileForm
      defaultValues={{ ...EMPTY, ...defaultValues }}
      backHref="/sites/exemplo-a"
      action={action}
    />,
  );
}

// O título da seção também nomeia a `section`: o campo é o `textbox` com o rótulo.
const field = (label: string) => screen.getByRole('textbox', { name: label });

describe('formulário do perfil do site', () => {
  it('cada seção tem a âncora do id do contrato, na ordem da tela', () => {
    renderForm(vi.fn(ok));

    const headings = screen.getAllByRole('heading', { level: 2 });
    expect(headings.map((heading) => [heading.id, heading.textContent])).toEqual([
      ['secao-description', 'Descrição curta'],
      ['secao-theme_audience', 'Tema e público'],
      ['secao-editorial_style', 'Linha editorial e estilo'],
      ['secao-seo', 'SEO'],
      ['secao-monetization', 'Monetização'],
      ['secao-visual_style', 'Estilo visual'],
      ['secao-fact_sheet', 'Ficha de fatos'],
    ]);
  });

  it('a ficha de fatos tem os três campos e nenhum botão', () => {
    renderForm(vi.fn(ok));

    const sheet = screen.getByRole('region', { name: 'Ficha de fatos' });
    expect(within(sheet).getAllByRole('textbox')).toEqual([
      field('Responsável'),
      field('Contato'),
      field('Serviços usados'),
    ]);
    expect(within(sheet).queryAllByRole('button')).toEqual([]);
  });

  it('parte do perfil salvo e envia os campos preenchidos; o vazio vai ausente', async () => {
    const user = userEvent.setup();
    const action = vi.fn(ok);
    renderForm(action, { editorialStyle: 'Tom leve.' });

    expect((field('Linha editorial e estilo') as HTMLTextAreaElement).value).toBe('Tom leve.');
    await user.type(field('SEO'), 'palavras');
    await user.type(field('Contato'), 'contato@exemplo.com');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(action).toHaveBeenCalled());
    // O SchemaForm manda o opcional vazio como `undefined`; o domínio o grava como texto vazio.
    const absent = Object.fromEntries(Object.keys(EMPTY).map((key) => [key, undefined]));
    expect(action).toHaveBeenCalledWith({
      ...absent,
      editorialStyle: 'Tom leve.',
      seo: 'palavras',
      factContact: 'contato@exemplo.com',
    });
    expect(router.refresh).toHaveBeenCalled();
  });

  it('a recusa do domínio volta no campo', async () => {
    const user = userEvent.setup();
    const action = vi.fn(() =>
      Promise.resolve<EntityFormResult>({
        ok: false,
        message: 'Não foi possível salvar.',
        issues: [{ path: ['seo'], message: 'Use até 20000 caracteres' }],
      }),
    );
    renderForm(action, { seo: 'palavras' });

    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(field('SEO').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getAllByText('Use até 20000 caracteres')).not.toHaveLength(0);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('a ficha inteira acima do teto volta no primeiro campo da ficha', async () => {
    const user = userEvent.setup();
    const action = vi.fn(() =>
      Promise.resolve<EntityFormResult>({
        ok: false,
        message: 'Não foi possível salvar.',
        issues: [{ path: ['factSheet'], message: 'A ficha de fatos inteira não cabe' }],
      }),
    );
    renderForm(action, { factResponsible: 'Ana', factContact: 'a@x', factServices: 'GA' });

    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(field('Responsável').getAttribute('aria-invalid')).toBe('true'));
    const sheet = screen.getByRole('region', { name: 'Ficha de fatos' });
    expect(within(sheet).getByText('A ficha de fatos inteira não cabe')).toBeTruthy();
  });

  it('texto acima do teto é recusado no campo, sem chamar a ação', async () => {
    const user = userEvent.setup();
    const action = vi.fn(ok);
    renderForm(action, { monetization: 'a'.repeat(20_001) });

    await user.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(field('Monetização').getAttribute('aria-invalid')).toBe('true'));
    expect(action).not.toHaveBeenCalled();
  });
});
