'use client';

import type { SiteGeneration } from '@orakel/generator-contract';
import { useMemo, useState } from 'react';
import { PiCaretRight } from 'react-icons/pi';

import DataTable, { type ColumnDef } from '@/components/shared/DataTable';
import { IconButton } from '@/components/shared/IconButton';
import { formatDateTime } from '@/components/shared/siteLabels.ts';
import { useListTable } from '@/components/shared/useListTable';
import type { ListConfig } from '@/components/shared/useListState.ts';
import { StateTag } from '@/components/sites/SiteStatus';
import type { GenerationCost } from '@/domain/generation/generation-kinds.ts';

import { GenerationCostDrawer, type LoadGenerationDetail } from './GenerationCostDrawer.tsx';
import { UNKNOWN_COST, formatUsd, generationState, lineCost } from './generationCost.ts';

/** Sem busca, filtro nem ordem (fora do escopo): a ordem é a do motor. */
const LIST: ListConfig = { filters: [], sortable: [], pageSizes: [10, 25, 50, 100] };

/** Linha da tabela: a geração do motor e o tipo de conteúdo já traduzido pelo Backoffice. */
export type GenerationCostRow = GenerationCost['rows'][number];

function CostCell({ generation }: { generation: SiteGeneration }) {
  const { knownUsd, unknownRuns } = lineCost(generation);
  if (knownUsd === null) return <span>{UNKNOWN_COST}</span>;
  return (
    <div className="flex flex-col whitespace-nowrap">
      <span className="tabular-nums">{formatUsd(knownUsd)}</span>
      {unknownRuns > 0 && <span className="text-xs">+ {UNKNOWN_COST}</span>}
    </div>
  );
}

const baseColumns: ColumnDef<GenerationCostRow>[] = [
  {
    header: 'Iniciada em',
    id: 'startedAt',
    enableSorting: false,
    cell: ({ row }) => formatDateTime(new Date(row.original.generation.startedAt), 'UTC'),
  },
  {
    header: 'Tipo',
    id: 'kind',
    enableSorting: false,
    cell: ({ row }) => row.original.kind,
  },
  {
    header: 'Estado',
    id: 'state',
    enableSorting: false,
    cell: ({ row }) => {
      const state = generationState(row.original.generation);
      return (
        <div className="flex flex-col gap-1">
          <StateTag color={state.color}>{state.label}</StateTag>
          {state.reason !== undefined && <span className="text-xs">{state.reason}</span>}
        </div>
      );
    },
  },
  {
    header: 'Custo',
    id: 'cost',
    enableSorting: false,
    cell: ({ row }) => <CostCell generation={row.original.generation} />,
  },
];

/** Coluna do botão que abre o painel de detalhe da linha (#1127). */
function detailColumn(open: (row: GenerationCostRow) => void): ColumnDef<GenerationCostRow> {
  return {
    header: () => <span className="sr-only">Detalhe</span>,
    id: 'detail',
    enableSorting: false,
    cell: ({ row }) => {
      const at = formatDateTime(new Date(row.original.generation.startedAt), 'UTC');
      return (
        <IconButton
          label={`Ver detalhe da geração de ${at}`}
          icon={<PiCaretRight />}
          onClick={() => open(row.original)}
        />
      );
    },
  };
}

/**
 * Gerações do mês (workspace#167, R2): a produção de artigo é uma linha, com a soma das etapas
 * e o estado (a interrompida, com o motivo e o custo já gasto); a geração assistida numa tela é
 * uma linha por execução. No DataTable do template, sem toolbar, como `GenerationRunsTable`.
 * A lista vazia é decidida pela página, que mostra o estado vazio no lugar dos totais também.
 * Cada linha tem o botão "Ver detalhe", que abre o `GenerationCostDrawer` (#1127); a linha em si
 * não é clicável, e o foco volta ao botão quando o painel fecha, como no `SiteBuildsTable`.
 */
export function GenerationCostTable({
  rows,
  loadDetail,
  labelledBy,
}: {
  rows: GenerationCostRow[];
  /** Leitura do detalhe de uma linha (`generationDetailAction` com o site). */
  loadDetail: LoadGenerationDetail;
  labelledBy?: string;
}) {
  const [selected, setSelected] = useState<GenerationCostRow | null>(null);
  const columns = useMemo(() => [...baseColumns, detailColumn(setSelected)], []);
  const { tableProps } = useListTable({ config: LIST, columns, data: rows });
  return (
    <>
      <DataTable
        compact
        aria-labelledby={labelledBy}
        instanceId="generation-cost-table"
        columns={columns}
        {...tableProps}
      />
      <GenerationCostDrawer row={selected} load={loadDetail} onClose={() => setSelected(null)} />
    </>
  );
}
