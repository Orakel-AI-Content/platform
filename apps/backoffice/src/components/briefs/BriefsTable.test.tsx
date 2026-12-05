// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ActionResult } from '@/components/shared/actionResult.ts';
import { toast } from '@/components/ui/toast';

import { BriefsTable, type BriefRow } from './BriefsTable.tsx';

// Fila de pautas: a ordem do servidor, com tema, autor e situação; arrastar manda a fila inteira
// das que aguardam e, recusado, volta à ordem anterior com o motivo; excluir confirma antes;
// sem content.write, sem alça nem ações; sem pautas, o estado vazio com a ação.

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

// O sensor de teclado da lib lê `event.keyCode`, que o happy-dom deixa em 0 (ver o teste da
// `DraggableTable`).
const KEYS = { ' ': 32, ArrowDown: 40 } as const;

function press(key: keyof typeof KEYS) {
  const target = document.activeElement ?? document.body;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'keyCode', { value: KEYS[key] });
  act(() => {
    target.dispatchEvent(event);
  });
}

const WAITING = { state: 'aguardando' } as const;

const ROWS: BriefRow[] = [
  { id: 1, topic: 'Café coado', authorName: 'Ana Souza', waiting: true, situation: WAITING },
  { id: 2, topic: 'Moagem', authorName: 'Bruno Lima', waiting: true, situation: WAITING },
  { id: 3, topic: 'Torra', authorName: 'Ana Souza', waiting: true, situation: WAITING },
];

const done = (message: string) => vi.fn(() => Promise.resolve<ActionResult>({ ok: true, message }));

async function renderTable(
  props: Partial<{
    rows: BriefRow[];
    canWrite: boolean;
    reorder: (ids: number[]) => Promise<ActionResult>;
    remove: (id: number) => Promise<ActionResult>;
  }> = {},
) {
  render(
    <>
      <h2 id="fila">Fila</h2>
      <BriefsTable
        siteId="exemplo-a"
        rows={props.rows ?? ROWS}
        canWrite={props.canWrite ?? true}
        reorder={props.reorder ?? done('Ordem da fila salva.')}
        remove={props.remove ?? done('Pauta excluída.')}
        emptyAction={<button type="button">Nova pauta</button>}
        labelledBy="fila"
      />
    </>,
  );
  // O `StrictModeDroppable` só desenha as linhas depois do primeiro quadro.
  const expected = (props.rows ?? ROWS).length;
  if (expected > 0) await waitFor(() => expect(topics()).toHaveLength(expected));
}

const topics = () =>
  within(screen.getByRole('table', { name: 'Fila' }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.textContent);

async function moveFirstDown() {
  (await screen.findByRole('button', { name: 'Mover Café coado, posição 1 de 3' })).focus();
  press(' ');
  press('ArrowDown');
  press(' ');
}

describe('fila de pautas', () => {
  it('mostra tema, autor e situação na ordem da fila', async () => {
    await renderTable();

    const [first] = within(screen.getByRole('table', { name: 'Fila' }))
      .getAllByRole('row')
      .slice(1);
    expect(first?.textContent).toContain('Café coado');
    expect(first?.textContent).toContain('Ana Souza');
    expect(first?.textContent).toContain('Aguardando');
    expect(topics().map((text) => text?.slice(0, text.indexOf('Aguardando')))).toEqual([
      'Café coado (ver anexos)Ana Souza',
      'Moagem (ver anexos)Bruno Lima',
      'Torra (ver anexos)Ana Souza',
    ]);
    expect(
      within(first as HTMLElement)
        .getByRole('link', { name: 'Café coado (ver anexos)' })
        .getAttribute('href'),
    ).toBe('/sites/exemplo-a/pautas/1');
  });

  it('mostra cada situação, o motivo da parada e o link para o artigo entregue', async () => {
    await renderTable({
      rows: [
        ROWS[0]!,
        {
          id: 4,
          topic: 'Prensa',
          authorName: 'Ana',
          waiting: false,
          situation: { state: 'em_producao' },
        },
        {
          id: 5,
          topic: 'Espresso',
          authorName: 'Ana',
          waiting: false,
          situation: { state: 'entregue', contentId: 42 },
        },
        {
          id: 6,
          topic: 'Chemex',
          authorName: 'Ana',
          waiting: false,
          situation: { state: 'parada', stopReason: 'cost_ceiling' },
        },
        {
          id: 7,
          topic: 'Aeropress',
          authorName: 'Ana',
          waiting: false,
          situation: { state: 'descartada' },
        },
      ],
    });
    const cells = topics();
    expect(cells[0]).toContain('Aguardando');
    expect(cells[1]).toContain('Em produção');
    expect(cells[2]).toContain('Entregue à revisão');
    expect(cells[3]).toContain('Parada por falha');
    expect(cells[3]).toContain('teto de custo atingido');
    expect(cells[4]).toContain('Descartada');
    expect(screen.getByRole('link', { name: 'Ver artigo da pauta Espresso' })).toHaveProperty(
      'pathname',
      '/sites/exemplo-a/revisao/42',
    );
    // Só a pauta que aguarda tem editar e excluir.
    expect(screen.getAllByRole('button', { name: /^Excluir / })).toHaveLength(1);
  });

  it('arrastar manda a fila inteira na nova ordem', async () => {
    const reorder = done('Ordem da fila salva.');
    await renderTable({ reorder });

    await moveFirstDown();

    await waitFor(() => expect(reorder).toHaveBeenCalledWith([2, 1, 3]));
    expect(topics()[0]).toContain('Moagem');
  });

  it('ordem recusada pelo domínio: volta à anterior e mostra o motivo', async () => {
    const reorder = vi.fn(() =>
      Promise.resolve<ActionResult>({ ok: false, message: 'A fila mudou: recarregue' }),
    );
    await renderTable({ reorder });

    await moveFirstDown();

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('A fila mudou: recarregue'),
    );
    expect(topics()[0]).toContain('Café coado');
  });

  it('editar leva ao formulário da pauta', async () => {
    await renderTable();

    expect(screen.getByRole('link', { name: 'Editar Moagem' }).getAttribute('href')).toBe(
      '/sites/exemplo-a/pautas/2',
    );
  });

  it('excluir pede confirmação e só então chama o domínio', async () => {
    const user = userEvent.setup();
    const remove = done('Pauta excluída.');
    await renderTable({ remove });

    await user.click(screen.getByRole('button', { name: 'Excluir Torra' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Excluir a pauta “Torra”?');
    expect(remove).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Excluir' }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith(3));
    await waitFor(() => expect(topics()).toHaveLength(2));
  });

  it('cancelar a exclusão não chama o domínio', async () => {
    const user = userEvent.setup();
    const remove = done('Pauta excluída.');
    await renderTable({ remove });

    await user.click(screen.getByRole('button', { name: 'Excluir Torra' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }),
    );

    expect(remove).not.toHaveBeenCalled();
    expect(topics()).toHaveLength(3);
  });

  it('sem content.write: a fila aparece sem alça, editar nem excluir', async () => {
    await renderTable({ canWrite: false });

    const table = await screen.findByRole('table', { name: 'Fila' });
    expect(topics()).toHaveLength(3);
    expect(within(table).queryAllByRole('button')).toHaveLength(0);
    // Só o tema, que leva à pauta para ler os anexos; sem "Editar".
    expect(
      within(table)
        .queryAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Café coado (ver anexos)', 'Moagem (ver anexos)', 'Torra (ver anexos)']);
  });

  it('sem pautas: o estado vazio com a chamada para cadastrar', async () => {
    await renderTable({ rows: [] });

    expect(screen.getByText('Nenhuma pauta na fila.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nova pauta' })).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
