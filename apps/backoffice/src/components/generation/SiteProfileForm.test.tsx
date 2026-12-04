// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import Modal from 'react-modal';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import { toast } from '@/components/ui/toast';
import { APP_ELEMENT_ID } from '@/components/ui/utils/modalApp';

import { SiteProfileForm, type SiteProfileProposeActions } from './SiteProfileForm.tsx';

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
// O painel da geração é um Drawer (react-modal), que esconde o contêiner da app.
let app: HTMLElement;
beforeEach(() => {
  app = document.createElement('div');
  app.id = APP_ELEMENT_ID;
  document.body.append(app);
  Modal.setAppElement(app);
});
afterEach(async () => {
  act(() => toast.removeAll());
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  cleanup();
  app.remove();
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

const PROPOSAL = {
  theme_audience: 'Tema proposto.',
  editorial_style: 'Linha proposta.',
  seo: 'SEO proposto.',
  monetization: 'Monetização proposta.',
  visual_style: 'Visual proposto.',
};
const proposed = (output = PROPOSAL, summary = '') =>
  Promise.resolve({
    ok: true as const,
    output,
    recipe: { id: 'site-profile', version: 1 },
    summary,
  });

function renderForm(
  action: (value: unknown) => Promise<EntityFormResult>,
  defaultValues: Partial<typeof EMPTY> = {},
  propose: SiteProfileProposeActions = { generate: vi.fn(), adjust: vi.fn() },
) {
  render(
    <SiteProfileForm
      defaultValues={{ ...EMPTY, ...defaultValues }}
      backHref="/sites/exemplo-a"
      action={action}
      propose={propose}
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

describe('Propor com IA (platform#1112)', () => {
  const value = (label: string) => (field(label) as HTMLTextAreaElement).value;

  it('sem descrição (ou só espaços), não pede a proposta e o campo dela mostra o erro', async () => {
    const user = userEvent.setup();
    const propose = { generate: vi.fn(() => proposed()), adjust: vi.fn() };
    renderForm(vi.fn(ok), { description: '   ' }, propose);

    await user.click(screen.getByRole('button', { name: 'Propor com IA' }));

    await waitFor(() => expect(field('Descrição curta').getAttribute('aria-invalid')).toBe('true'));
    expect(
      screen.getAllByText('Escreva a descrição curta para a IA propor as seções.'),
    ).not.toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(propose.generate).not.toHaveBeenCalled();
  });

  it('pede com a descrição digitada e mostra as cinco seções, marcadas, com a receita', async () => {
    const user = userEvent.setup();
    const propose = { generate: vi.fn(() => proposed()), adjust: vi.fn() };
    renderForm(vi.fn(ok), {}, propose);

    await user.type(field('Descrição curta'), 'Café para iniciantes.');
    await user.click(screen.getByRole('button', { name: 'Propor com IA' }));
    const drawer = await screen.findByRole('dialog', { name: 'Propor o perfil com IA' });
    await user.click(within(drawer).getByRole('button', { name: 'Gerar proposta' }));

    const proposal = await within(drawer).findByRole('region', { name: 'Proposta' });
    expect(propose.generate).toHaveBeenCalledWith('Café para iniciantes.');
    expect(proposal.textContent).toContain('Receita site-profile, versão 1');
    for (const text of Object.values(PROPOSAL)) expect(proposal.textContent).toContain(text);
    const boxes = within(proposal).getAllByRole('checkbox');
    expect(boxes).toHaveLength(5);
    expect(boxes.every((box) => (box as HTMLInputElement).checked)).toBe(true);
    // Antes de aceitar, o formulário fica como estava.
    expect(value('Tema e público')).toBe('');
  });

  it('aceitar aplica só as marcadas; as demais e a ficha de fatos ficam como estavam', async () => {
    const user = userEvent.setup();
    const action = vi.fn(ok);
    const propose = { generate: vi.fn(() => proposed()), adjust: vi.fn() };
    const facts = { factResponsible: 'Ana', factContact: 'a@x', factServices: 'GA' };
    renderForm(
      action,
      { description: 'Café.', seo: 'SEO salvo.', visualStyle: 'Visual salvo.', ...facts },
      propose,
    );

    await user.click(screen.getByRole('button', { name: 'Propor com IA' }));
    const drawer = await screen.findByRole('dialog', { name: 'Propor o perfil com IA' });
    await user.click(within(drawer).getByRole('button', { name: 'Gerar proposta' }));
    const proposal = await within(drawer).findByRole('region', { name: 'Proposta' });
    await user.click(within(proposal).getByRole('checkbox', { name: 'SEO' }));
    await user.click(within(proposal).getByRole('checkbox', { name: 'Estilo visual' }));
    await user.click(within(drawer).getByRole('button', { name: 'Aceitar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(value('Tema e público')).toBe('Tema proposto.');
    expect(value('Linha editorial e estilo')).toBe('Linha proposta.');
    expect(value('Monetização')).toBe('Monetização proposta.');
    expect(value('SEO')).toBe('SEO salvo.');
    expect(value('Estilo visual')).toBe('Visual salvo.');
    expect([value('Responsável'), value('Contato'), value('Serviços usados')]).toEqual([
      'Ana',
      'a@x',
      'GA',
    ]);
    // Nada foi gravado: só "Salvar" chama a ação.
    expect(action).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith(
        expect.objectContaining({ themeAudience: 'Tema proposto.', seo: 'SEO salvo.', ...facts }),
      ),
    );
  });

  it('o ajuste manda a descrição e o comentário e volta a marcar as cinco seções', async () => {
    const user = userEvent.setup();
    const adjusted = { ...PROPOSAL, seo: 'SEO ajustado.' };
    const propose = {
      generate: vi.fn(() => proposed()),
      adjust: vi.fn(() => proposed(adjusted, 'Ajustado.')),
    };
    renderForm(vi.fn(ok), { description: 'Café.' }, propose);

    await user.click(screen.getByRole('button', { name: 'Propor com IA' }));
    const drawer = await screen.findByRole('dialog', { name: 'Propor o perfil com IA' });
    await user.click(within(drawer).getByRole('button', { name: 'Gerar proposta' }));
    const proposal = await within(drawer).findByRole('region', { name: 'Proposta' });
    await user.click(within(proposal).getByRole('checkbox', { name: 'SEO' }));
    await user.type(
      within(drawer).getByRole('textbox', { name: 'Comentário para ajustar' }),
      'Mais termos.',
    );
    await user.click(within(drawer).getByRole('button', { name: 'Pedir ajuste' }));

    await waitFor(() => expect(proposal.textContent).toContain('SEO ajustado.'));
    expect(propose.adjust).toHaveBeenCalledWith('Café.', {
      currentOutput: PROPOSAL,
      comment: 'Mais termos.',
      summary: '',
    });
    const boxes = within(proposal).getAllByRole('checkbox');
    expect(boxes.every((box) => (box as HTMLInputElement).checked)).toBe(true);
  });
});
