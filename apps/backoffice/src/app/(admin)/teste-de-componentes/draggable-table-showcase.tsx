'use client';

import { useState } from 'react';

import DraggableTable, { type DraggableTableColumnDef } from '@/components/shared/DraggableTable';
import { Card } from '@/components/ui/Card';
import { Switcher } from '@/components/ui/Switcher';

// Seção da lista ordenável na vitrine (#1142): a `DraggableTable` portada do `DragAndDrop` do
// Ecme, com uma fila de pautas de exemplo. Arrastar pela alça ou pelo teclado (espaço, setas,
// espaço) muda a ordem, que aparece abaixo da tabela; o interruptor liga o somente leitura.

type Pauta = { id: string; tema: string; autor: string };

const PAUTAS: Pauta[] = [
  { id: 'cafe-coado', tema: 'Café coado em casa', autor: 'Ana' },
  { id: 'moagem', tema: 'Moagem para cada método', autor: 'Bruno' },
  { id: 'torra', tema: 'Torra clara ou escura', autor: 'Ana' },
  { id: 'agua', tema: 'A água do café', autor: 'Carla' },
];

const COLUNAS: DraggableTableColumnDef<Pauta>[] = [
  { header: 'Tema', accessorKey: 'tema' },
  { header: 'Autor', accessorKey: 'autor' },
];

export function DraggableTableShowcase() {
  const [pautas, setPautas] = useState(PAUTAS);
  const [readOnly, setReadOnly] = useState(false);

  return (
    <section aria-labelledby="vitrine-draggable-table" className="space-y-3">
      <h2 id="vitrine-draggable-table" className="text-lg font-semibold">
        Lista ordenável
      </h2>
      <Card>
        <div className="space-y-4">
          <Switcher
            aria-label="Somente leitura"
            checked={readOnly}
            onChange={(checked) => setReadOnly(checked)}
          />
          <DraggableTable
            aria-label="Fila de pautas"
            data={pautas}
            columns={COLUNAS}
            getRowId={(pauta) => pauta.id}
            getRowLabel={(pauta) => pauta.tema}
            onReorder={setPautas}
            readOnly={readOnly}
          />
          <p>Ordem: {pautas.map((pauta) => pauta.tema).join(', ')}</p>
        </div>
      </Card>
    </section>
  );
}
