// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import DraggableTable, { DRAG_HANDLE_INSTRUCTIONS } from './DraggableTable.tsx';
import type { DraggableTableColumnDef } from './DraggableTable.tsx';

// Lista ordenável portada do Ecme (#1142): pelo teclado (espaço pega, setas movem, espaço solta)
// a nova ordem chega ao `onReorder`; somente leitura não tem alça nem move; instruções e
// anúncios em pt-BR.

afterEach(cleanup);

// O sensor de teclado da lib lê `event.keyCode`, que o happy-dom deixa em 0 (nem o user-event nem
// o init do KeyboardEvent o preenchem); a tecla vai com o `keyCode` definido à mão.
const KEYS = { ' ': 32, Escape: 27, ArrowUp: 38, ArrowDown: 40 } as const;

function press(key: keyof typeof KEYS) {
  const target = document.activeElement ?? document.body;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'keyCode', { value: KEYS[key] });
  act(() => {
    target.dispatchEvent(event);
  });
}

type Pauta = { id: string; tema: string };

const PAUTAS: Pauta[] = [
  { id: 'a', tema: 'Café coado' },
  { id: 'b', tema: 'Moagem' },
  { id: 'c', tema: 'Torra' },
];

const COLUMNS: DraggableTableColumnDef<Pauta>[] = [{ header: 'Tema', accessorKey: 'tema' }];

function renderTable(props: { onReorder?: (next: Pauta[]) => void; readOnly?: boolean } = {}) {
  return render(
    <DraggableTable
      aria-label="Fila de pautas"
      data={PAUTAS}
      columns={COLUMNS}
      getRowId={(pauta) => pauta.id}
      getRowLabel={(pauta) => pauta.tema}
      {...props}
    />,
  );
}

const temas = () =>
  within(screen.getByRole('table', { name: 'Fila de pautas' }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell').at(-1)?.textContent);

describe('DraggableTable', () => {
  it('move um item pelo teclado e devolve a nova ordem em onReorder', async () => {
    const onReorder = vi.fn();
    renderTable({ onReorder });

    const handle = await screen.findByRole('button', { name: 'Mover Café coado, posição 1 de 3' });
    handle.focus();
    press(' ');
    press('ArrowDown');
    press(' ');

    await waitFor(() => expect(onReorder).toHaveBeenCalledTimes(1));
    expect(onReorder.mock.calls[0]?.[0]).toEqual([PAUTAS[1], PAUTAS[0], PAUTAS[2]]);
    expect(temas()).toEqual(['Moagem', 'Café coado', 'Torra']);
    expect(await screen.findByText('Você soltou Café coado na posição 2 de 3.')).toBeTruthy();
  });

  it('a alça descreve o uso em pt-BR', async () => {
    renderTable({ onReorder: vi.fn() });
    const handle = await screen.findByRole('button', { name: 'Mover Moagem, posição 2 de 3' });
    const describedBy = handle.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe(DRAG_HANDLE_INSTRUCTIONS);
  });

  it('Esc cancela: a ordem não muda e o anúncio diz onde o item ficou', async () => {
    const onReorder = vi.fn();
    renderTable({ onReorder });

    (await screen.findByRole('button', { name: /^Mover Torra/ })).focus();
    press(' ');
    press('ArrowUp');
    press('Escape');

    expect(
      await screen.findByText('Movimento cancelado. Torra voltou à posição 3 de 3.'),
    ).toBeTruthy();
    expect(onReorder).not.toHaveBeenCalled();
    expect(temas()).toEqual(['Café coado', 'Moagem', 'Torra']);
  });

  it.each([
    ['sem onReorder', {}],
    ['com readOnly', { onReorder: vi.fn(), readOnly: true }],
  ])('somente leitura (%s): sem alça, e o teclado não move', async (_caso, props) => {
    renderTable(props);

    const table = await screen.findByRole('table', { name: 'Fila de pautas' });
    await waitFor(() => expect(temas()).toHaveLength(3));
    expect(within(table).queryAllByRole('button')).toHaveLength(0);

    within(table).getAllByRole('cell')[0]?.focus();
    press(' ');
    press('ArrowDown');
    press(' ');

    expect(temas()).toEqual(['Café coado', 'Moagem', 'Torra']);
    if ('onReorder' in props) expect(props.onReorder).not.toHaveBeenCalled();
  });
});
