// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import Modal from 'react-modal';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GenerationResult } from '@/components/generation/generationResult.ts';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import { APP_ELEMENT_ID } from '@/components/ui/utils/modalApp';

import { BriefSuggestions, type BriefSuggestionsActions } from './BriefSuggestions.tsx';

// "Sugerir pautas" (workspace#169, R3): quantidade e orientação vão no pedido; só as marcadas
// entram, com o autor escolhido; sem nada marcado ou sem autor, não dá para adicionar; seção do
// perfil ausente leva ao perfil.

type Output = { topics: string[] };

const pushSuccess = vi.hoisted(() => vi.fn());
vi.mock('@/components/shared/ActionFeedback.tsx', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pushSuccess,
}));

const AUTHORS = [
  { id: 3, label: 'Ana Souza' },
  { id: 5, label: 'Bruno Lima' },
];
const RECIPE = { id: 'brief-suggestions', version: 1 };
const batch: GenerationResult<Output> = {
  ok: true,
  output: { topics: ['Mudas de outono', 'Rega de suculentas', 'Poda de roseiras'] },
  recipe: RECIPE,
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
  app = document.createElement('div');
  app.id = APP_ELEMENT_ID;
  document.body.append(app);
  Modal.setAppElement(app);
});
afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  await waitFor(() => expect(document.querySelector('.drawer-portal')).toBeNull());
  app.remove();
});

function setup(
  suggest: BriefSuggestionsActions['suggest'],
  approve: BriefSuggestionsActions['approve'] = vi.fn(() =>
    Promise.resolve<ActionResult>({ ok: true, message: '2 pautas entraram no fim da fila.' }),
  ),
  authors = AUTHORS,
) {
  render(<BriefSuggestions siteId="exemplo-a" authors={authors} actions={{ suggest, approve }} />, {
    container: app,
  });
  return { approve };
}

async function openDrawer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Sugerir pautas' }));
  return screen.getByRole('dialog', { name: 'Sugerir pautas com IA' });
}

describe('sugestões de pauta', () => {
  it('pede com a quantidade e a orientação; adiciona só as marcadas, com o autor', async () => {
    const user = userEvent.setup();
    const suggest = vi.fn(() => Promise.resolve(batch));
    const { approve } = setup(suggest);
    const dialog = await openDrawer(user);

    const quantity = within(dialog).getByRole('radiogroup', { name: 'Quantidade de sugestões' });
    expect(within(quantity).getByRole<HTMLInputElement>('radio', { name: '10' }).checked).toBe(
      true,
    );
    await user.click(within(quantity).getByRole('radio', { name: '20' }));
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Orientação (opcional)' }),
      'Outono',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Pedir sugestões' }));
    expect(suggest).toHaveBeenCalledWith({ quantity: 20, request: 'Outono' });

    await within(dialog).findByText('Mudas de outono');
    const add = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Adicionar à fila' });
    expect(add.disabled).toBe(true);

    await user.click(within(dialog).getByRole('checkbox', { name: 'Mudas de outono' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Poda de roseiras' }));
    expect(add.disabled).toBe(true);
    await user.click(within(dialog).getByRole('combobox', { name: 'Autor das pautas' }));
    await user.click(await screen.findByText('Bruno Lima'));
    expect(add.disabled).toBe(false);

    await user.click(add);
    expect(approve).toHaveBeenCalledExactlyOnceWith({
      topics: ['Mudas de outono', 'Poda de roseiras'],
      authorId: 5,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(pushSuccess).toHaveBeenCalledWith('2 pautas entraram no fim da fila.');
  });

  it('recusa da aprovação fica no painel, com o motivo', async () => {
    const user = userEvent.setup();
    const approve = vi.fn(() =>
      Promise.resolve<ActionResult>({ ok: false, message: 'O autor não existe neste site' }),
    );
    setup(() => Promise.resolve(batch), approve, [AUTHORS[0]!]);
    const dialog = await openDrawer(user);
    await user.click(within(dialog).getByRole('button', { name: 'Pedir sugestões' }));
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Rega de suculentas' }));

    // Com um autor só, ele já vem escolhido.
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar à fila' }));
    expect(approve).toHaveBeenCalledWith({ topics: ['Rega de suculentas'], authorId: 3 });
    expect(await within(dialog).findByText('O autor não existe neste site')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('seção do perfil ausente leva ao perfil', async () => {
    const user = userEvent.setup();
    setup(() =>
      Promise.resolve<GenerationResult<Output>>({
        ok: false,
        reason: 'missing_sections',
        missingSections: ['seo'],
      }),
    );
    const dialog = await openDrawer(user);
    await user.click(within(dialog).getByRole('button', { name: 'Pedir sugestões' }));

    const link = await within(dialog).findByRole('link', { name: 'SEO' });
    expect(link.getAttribute('href')).toBe('/sites/exemplo-a/perfil#secao-seo');
  });

  it('lote sem tema novo avisa e não deixa adicionar', async () => {
    const user = userEvent.setup();
    setup(() => Promise.resolve({ ...batch, output: { topics: [] } }));
    const dialog = await openDrawer(user);
    await user.click(within(dialog).getByRole('button', { name: 'Pedir sugestões' }));

    expect(await within(dialog).findByText(/Todas as sugestões repetiam temas/)).toBeTruthy();
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Adicionar à fila' }).disabled,
    ).toBe(true);
  });

  it('sem autores no site, avisa com o link para cadastrar', async () => {
    const user = userEvent.setup();
    setup(() => Promise.resolve(batch), undefined, []);
    const dialog = await openDrawer(user);
    await user.click(within(dialog).getByRole('button', { name: 'Pedir sugestões' }));

    const link = await within(dialog).findByRole('link', { name: 'Autores' });
    expect(link.getAttribute('href')).toBe('/sites/exemplo-a/autores');
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Adicionar à fila' }).disabled,
    ).toBe(true);
  });
});
