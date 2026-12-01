// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import Modal from 'react-modal';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_ELEMENT_ID } from '@/components/ui/utils/modalApp';

import { GenerationExample } from './generation-example.tsx';

// Formulário de exemplo (#1028): o perfil e a instrução digitados vão no pedido, só as seções
// preenchidas, e o campo só muda quando a pessoa aceita a proposta.

const actions = vi.hoisted(() => ({
  generateExampleAction: vi.fn(),
  adjustExampleAction: vi.fn(),
}));
vi.mock('./actions.ts', () => actions);

const proposal = {
  ok: true,
  output: { text: 'Proposta da IA' },
  recipe: { id: 'example', version: 1 },
  summary: '',
};

let app: HTMLElement;

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(() => {
  vi.resetAllMocks();
  actions.generateExampleAction.mockResolvedValue(proposal);
  app = document.createElement('div');
  app.id = APP_ELEMENT_ID;
  document.body.append(app);
  Modal.setAppElement(app);
});
afterEach(async () => {
  cleanup();
  await waitFor(() => expect(document.querySelector('.drawer-portal')).toBeNull());
  app.remove();
});

describe('GenerationExample', () => {
  it('pede com o perfil preenchido e a instrução, e só muda o campo ao aceitar', async () => {
    const user = userEvent.setup();
    render(<GenerationExample />, { container: app });
    await user.type(screen.getByLabelText('Tema e público'), 'Café para iniciantes');
    await user.type(screen.getByLabelText('Instrução extra'), 'Cite o Brasil.');
    const field = screen.getByLabelText<HTMLTextAreaElement>('Apresentação do site');
    await user.type(field, 'Valor anterior');

    await user.click(screen.getByRole('button', { name: 'Gerar com IA' }));
    const dialog = screen.getByRole('dialog', { name: 'Gerar apresentação do site' });
    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));
    await within(dialog).findByText('Proposta da IA');

    expect(actions.generateExampleAction).toHaveBeenCalledWith({
      profile: { theme_audience: 'Café para iniciantes' },
      extraInstructions: 'Cite o Brasil.',
    });
    expect(field.value).toBe('Valor anterior');

    await user.click(within(dialog).getByRole('button', { name: 'Aceitar' }));
    expect(field.value).toBe('Proposta da IA');
  });
});
