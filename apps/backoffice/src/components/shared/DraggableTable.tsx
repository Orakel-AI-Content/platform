// Ecme v1.3.10 (e5f9a1d): src/views/ui-components/data-display/Table/DragAndDrop.tsx
// Adaptado (#1142) como peça genérica: recebe os itens, as colunas e o id de cada item e devolve
// a lista na nova ordem em `onReorder`, em vez dos dados de exemplo e do estado próprio do
// template. Mudanças de acessibilidade:
// - a alça é só a célula do ícone, com nome ("Mover <item>, posição 2 de 5"), e não a linha
//   inteira: a linha continua linha de tabela para o leitor de tela;
// - instruções da alça e anúncios do arrastar em pt-BR (os da lib são em inglês);
// - somente leitura (sem `onReorder`, ou `readOnly`) tira a coluna da alça e desliga o arrastar.
// O `Droppable` passa pelo `StrictModeDroppable`, como o próprio template recomenda.
'use client';

import { useMemo, useState } from 'react';
import { DragDropContext, Draggable } from '@hello-pangea/dnd';
import { MdDragIndicator } from 'react-icons/md';
import {
  columnVisibilityFeature,
  flexRender,
  tableFeatures,
  useTable,
} from '@tanstack/react-table';
import Table from '@/components/ui/Table';
import StrictModeDroppable from './StrictModeDroppable';
import reoderArray from './reoderArray';
import type { DragStart, DragUpdate, DropResult, ResponderProvided } from '@hello-pangea/dnd';
import type { ColumnDef, RowData } from '@tanstack/react-table';
import type { TableProps } from '@/components/ui/Table';

export const draggableTableFeatures = tableFeatures({ columnVisibilityFeature });

export type DraggableTableFeatures = typeof draggableTableFeatures;

export type DraggableTableColumnDef<T extends RowData> = ColumnDef<DraggableTableFeatures, T>;

export interface DraggableTableProps<T extends RowData> extends Omit<TableProps, 'children'> {
  /** Itens na ordem atual. A peça mostra a nova ordem logo ao soltar e a devolve em `onReorder`. */
  data: T[];
  columns: DraggableTableColumnDef<T>[];
  /** Id estável de cada item (chave do `Draggable`). */
  getRowId: (row: T) => string;
  /** Nome do item na alça e nos anúncios ("Pauta sobre café"). */
  getRowLabel: (row: T) => string;
  /** Recebe a lista na nova ordem. Sem ele, a lista é só de leitura. */
  onReorder?: (next: T[]) => void;
  /** Desliga o arrastar mesmo com `onReorder` (ex.: enquanto a nova ordem é gravada). */
  readOnly?: boolean;
}

export const DRAG_HANDLE_INSTRUCTIONS =
  'Para mudar a ordem, pressione espaço para pegar o item, use as setas para cima e para baixo para movê-lo e espaço de novo para soltar. Esc cancela.';

const position = (index: number, total: number) => `posição ${index + 1} de ${total}`;

const { Tr, Th, Td, THead, TBody } = Table;

function DraggableTable<T extends RowData>(props: DraggableTableProps<T>) {
  const { data, columns, getRowId, getRowLabel, onReorder, readOnly = false, ...rest } = props;

  // Espelho local: mostra a nova ordem no mesmo quadro em que o item é solto (a lib pede a ordem
  // nova já no `onDragEnd`), e volta a seguir `data` quando quem usa manda outra lista.
  const [rows, setRows] = useState(data);
  const [source, setSource] = useState(data);
  if (source !== data) {
    setSource(data);
    setRows(data);
  }

  const draggable = Boolean(onReorder) && !readOnly;
  const total = rows.length;
  const labelAt = (index: number) => {
    const row = rows[index];
    return row === undefined ? '' : getRowLabel(row);
  };

  const finalColumns = useMemo<DraggableTableColumnDef<T>[]>(
    () =>
      draggable
        ? [
            {
              id: 'dragger',
              header: () => <span className="sr-only">Ordem</span>,
              cell: () => null,
            },
            ...columns,
          ]
        : columns,
    [columns, draggable],
  );

  const table = useTable({
    features: draggableTableFeatures,
    data: rows,
    columns: finalColumns,
    getRowId: (row) => getRowId(row),
  });

  const handleDragStart = (start: DragStart, provided: ResponderProvided) => {
    provided.announce(
      `Você pegou ${labelAt(start.source.index)}, na ${position(start.source.index, total)}.`,
    );
  };

  const handleDragUpdate = (update: DragUpdate, provided: ResponderProvided) => {
    const { destination } = update;
    provided.announce(
      destination
        ? `${labelAt(update.source.index)} está agora na ${position(destination.index, total)}.`
        : `${labelAt(update.source.index)} está fora da lista.`,
    );
  };

  const handleDragEnd = (result: DropResult, provided: ResponderProvided) => {
    const { source: from, destination, reason } = result;
    const label = labelAt(from.index);
    if (reason === 'CANCEL' || !destination) {
      provided.announce(`Movimento cancelado. ${label} voltou à ${position(from.index, total)}.`);
      return;
    }
    provided.announce(`Você soltou ${label} na ${position(destination.index, total)}.`);
    if (destination.index === from.index) return;
    const next = reoderArray(rows, from.index, destination.index);
    setRows(next);
    onReorder?.(next);
  };

  return (
    <DragDropContext
      dragHandleUsageInstructions={DRAG_HANDLE_INSTRUCTIONS}
      onDragStart={handleDragStart}
      onDragUpdate={handleDragUpdate}
      onDragEnd={handleDragEnd}
    >
      <Table {...rest}>
        <THead>
          {table.getHeaderGroups().map((headerGroup) => (
            <Tr key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <Th key={header.id} colSpan={header.colSpan}>
                  {header.isPlaceholder
                    ? null
                    : flexRender(header.column.columnDef.header, header.getContext())}
                </Th>
              ))}
            </Tr>
          ))}
        </THead>
        <StrictModeDroppable droppableId="table-body" isDropDisabled={!draggable}>
          {(droppableProvided) => (
            <TBody ref={droppableProvided.innerRef} {...droppableProvided.droppableProps}>
              {table.getRowModel().rows.map((row) => (
                <Draggable
                  key={row.id}
                  draggableId={row.id}
                  index={row.index}
                  isDragDisabled={!draggable}
                >
                  {(provided, snapshot) => (
                    <Tr
                      ref={provided.innerRef}
                      className={snapshot.isDragging ? 'table' : ''}
                      {...provided.draggableProps}
                    >
                      {row.getVisibleCells().map((cell) =>
                        cell.column.id === 'dragger' ? (
                          <Td key={cell.id} className="w-0">
                            <span
                              {...provided.dragHandleProps}
                              aria-label={`Mover ${getRowLabel(row.original)}, ${position(row.index, total)}`}
                              className="inline-flex size-8 cursor-grab items-center justify-center rounded-lg text-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                            >
                              <MdDragIndicator aria-hidden />
                            </span>
                          </Td>
                        ) : (
                          <Td key={cell.id}>
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </Td>
                        ),
                      )}
                    </Tr>
                  )}
                </Draggable>
              ))}
              {droppableProvided.placeholder}
            </TBody>
          )}
        </StrictModeDroppable>
      </Table>
    </DragDropContext>
  );
}

export default DraggableTable;
