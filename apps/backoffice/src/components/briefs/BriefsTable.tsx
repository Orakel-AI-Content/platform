'use client';

import Link from 'next/link';
import { useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import { TbBan, TbPencil, TbPlayerPlay, TbRefresh, TbTrash } from 'react-icons/tb';

import { ActionAlert, pushSuccess } from '@/components/shared/ActionFeedback.tsx';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import ConfirmDialog, { dangerConfirmButtonProps } from '@/components/shared/ConfirmDialog.tsx';
import DraggableTable, { type DraggableTableColumnDef } from '@/components/shared/DraggableTable';
import { EmptyState } from '@/components/shared/EmptyState';
import { IconButton } from '@/components/shared/IconButton';
import { ROW_LINK_CLASS } from '@/components/shared/rowLink';
import { Truncated } from '@/components/shared/Truncated';
import type { BriefSituation as Situation } from '@/domain/briefs/brief-state.ts';

import { BriefSituation } from './BriefSituation.tsx';
import { ReviewCeilingWarning } from './ReviewCeilingWarning.tsx';

// Fila de pautas do site (workspace#169, R1, R2 e R4), na ordem definida pela pessoa: a
// `DraggableTable` com tema, autor e situação (com o motivo da parada ou o link para o artigo
// entregue). O tema leva à página da pauta, com os anexos, em qualquer situação. Com
// `content.write`, a alça de arrastar e, por
// linha, editar (link para o formulário) e excluir (com confirmação). A nova ordem aparece logo
// ao soltar e é gravada pelo domínio com a fila inteira das que aguardam; recusada (fila velha,
// sem permissão), a lista volta à ordem anterior e o motivo vai para o `ActionAlert`. Sem
// `content.write`, só a leitura: sem alça nem ações. "Produzir agora" (workspace#170, R4)
// dispara a pauta que aguarda depois da confirmação, que avisa quando a fila de revisão está no
// teto; confirmar dispara mesmo assim. Disparada, a pauta deixa de aguardar e perde as ações.
// A pauta parada (workspace#174, R4) tem, com confirmação, "Tentar de novo", que a devolve à
// fila aguardando, e "Descartar"; descartada, fica sem ações.

export type BriefRow = {
  id: number;
  topic: string;
  authorName: string;
  /** Sem produção nem descarte: só ela se edita, exclui e reordena. */
  waiting: boolean;
  situation: Situation;
};

export function BriefsTable({
  siteId,
  rows,
  canWrite,
  reorder,
  remove,
  produce,
  retry,
  discard,
  atCeiling = false,
  emptyAction,
  labelledBy,
}: {
  siteId: string;
  /** Pautas na ordem da fila. */
  rows: BriefRow[];
  canWrite: boolean;
  /** Grava a nova ordem: os ids de todas as pautas que aguardam. */
  reorder: (briefIds: number[]) => Promise<ActionResult>;
  /** Exclui uma pauta que aguarda. */
  remove: (briefId: number) => Promise<ActionResult>;
  /** Dispara agora a produção de uma pauta que aguarda. */
  produce: (briefId: number) => Promise<ActionResult>;
  /** Devolve a pauta parada à fila, aguardando na mesma posição. */
  retry: (briefId: number) => Promise<ActionResult>;
  /** Descarta a pauta parada. */
  discard: (briefId: number) => Promise<ActionResult>;
  /** Fila de revisão do site no teto do ritmo: a confirmação do disparo avisa. */
  atCeiling?: boolean;
  /** A ação principal do cabeçalho, repetida no estado vazio. */
  emptyAction?: ReactNode;
  labelledBy: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // Ordem na tela: segue `rows` e, ao soltar, a nova ordem antes de o domínio responder.
  const [order, setOrder] = useState(rows);
  const [source, setSource] = useState(rows);
  if (source !== rows) {
    setSource(rows);
    setOrder(rows);
  }
  const [removing, setRemoving] = useState<BriefRow | null>(null);
  const [producing, setProducing] = useState<BriefRow | null>(null);
  const [retrying, setRetrying] = useState<BriefRow | null>(null);
  const [discarding, setDiscarding] = useState<BriefRow | null>(null);
  /** Lista, para onde o foco vai quando a linha da pauta excluída some. */
  const tableRef = useRef<HTMLDivElement>(null);
  /** Confirmou a ação da linha: o botão de origem vai sumir, e o foco não volta a ele. */
  const confirmed = useRef(false);
  const focusAfterConfirm = () => {
    if (!confirmed.current) return;
    confirmed.current = false;
    tableRef.current?.focus();
  };

  const report = (result: ActionResult) => {
    if (result.ok) pushSuccess(result.message);
    else setError(result.message);
    return result.ok;
  };

  const handleReorder = (next: BriefRow[]) => {
    const previous = order;
    setOrder(next);
    setError(null);
    startTransition(async () => {
      const ids = next.filter((row) => row.waiting).map((row) => row.id);
      if (!report(await reorder(ids))) setOrder(previous);
    });
  };

  const confirmRemove = () => {
    const target = removing;
    confirmed.current = true;
    setRemoving(null);
    if (target === null) return;
    setError(null);
    startTransition(async () => {
      if (report(await remove(target.id))) {
        setOrder((current) => current.filter((row) => row.id !== target.id));
      }
    });
  };

  const confirmProduce = () => {
    const target = producing;
    confirmed.current = true;
    setProducing(null);
    if (target === null) return;
    setError(null);
    startTransition(async () => {
      report(await produce(target.id));
    });
  };

  /** Fecha a confirmação e chama a ação da pauta parada; a tela nova vem da revalidação. */
  const confirmStopped = (
    target: BriefRow | null,
    close: (row: null) => void,
    run: (briefId: number) => Promise<ActionResult>,
  ) => {
    confirmed.current = true;
    close(null);
    if (target === null) return;
    setError(null);
    startTransition(async () => {
      report(await run(target.id));
    });
  };

  const columns = useMemo<DraggableTableColumnDef<BriefRow>[]>(() => {
    const base: DraggableTableColumnDef<BriefRow>[] = [
      {
        id: 'topic',
        header: 'Tema',
        cell: ({ row }) => (
          <Link href={`/sites/${siteId}/pautas/${row.original.id}`} className={ROW_LINK_CLASS}>
            <Truncated className="max-w-md" text={row.original.topic} />
            <span className="sr-only"> (ver anexos)</span>
          </Link>
        ),
      },
      { id: 'author', header: 'Autor', cell: ({ row }) => row.original.authorName },
      {
        id: 'state',
        header: 'Situação',
        cell: ({ row }) => (
          <BriefSituation
            siteId={siteId}
            topic={row.original.topic}
            situation={row.original.situation}
          />
        ),
      },
    ];
    if (!canWrite) return base;
    return [
      ...base,
      {
        id: 'actions',
        header: () => <span className="sr-only">Ações</span>,
        cell: ({ row }) =>
          row.original.situation.state === 'parada' ? (
            <div className="flex justify-end gap-1">
              <IconButton
                label={`Tentar de novo ${row.original.topic}`}
                icon={<TbRefresh />}
                onClick={() => setRetrying(row.original)}
              />
              <IconButton
                label={`Descartar ${row.original.topic}`}
                icon={<TbBan />}
                onClick={() => setDiscarding(row.original)}
              />
            </div>
          ) : row.original.waiting ? (
            <div className="flex justify-end gap-1">
              <IconButton
                label={`Produzir agora ${row.original.topic}`}
                icon={<TbPlayerPlay />}
                onClick={() => setProducing(row.original)}
              />
              <IconButton
                asElement={Link}
                href={`/sites/${siteId}/pautas/${row.original.id}`}
                label={`Editar ${row.original.topic}`}
                icon={<TbPencil />}
              />
              <IconButton
                label={`Excluir ${row.original.topic}`}
                icon={<TbTrash />}
                onClick={() => setRemoving(row.original)}
              />
            </div>
          ) : null,
      },
    ];
  }, [canWrite, siteId]);

  if (order.length === 0) {
    return <EmptyState action={emptyAction}>Nenhuma pauta na fila.</EmptyState>;
  }

  return (
    <div ref={tableRef} tabIndex={-1} className="flex flex-col gap-4 outline-none">
      <ActionAlert error={error} />
      <DraggableTable
        aria-labelledby={labelledBy}
        data={order}
        columns={columns}
        getRowId={(row) => String(row.id)}
        getRowLabel={(row) => row.topic}
        onReorder={canWrite ? handleReorder : undefined}
        readOnly={pending}
      />
      <ConfirmDialog
        isOpen={removing !== null}
        type="danger"
        title={`Excluir a pauta “${removing?.topic ?? ''}”?`}
        confirmText="Excluir"
        confirmButtonProps={dangerConfirmButtonProps}
        onCancel={() => setRemoving(null)}
        onConfirm={confirmRemove}
        onAfterClose={focusAfterConfirm}
      >
        <p>A pauta sai da fila e não pode ser recuperada.</p>
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={producing !== null}
        type={atCeiling ? 'warning' : 'info'}
        title={`Produzir agora a pauta “${producing?.topic ?? ''}”?`}
        confirmText="Produzir"
        onCancel={() => setProducing(null)}
        onConfirm={confirmProduce}
        onAfterClose={focusAfterConfirm}
      >
        <p>O motor começa o artigo agora, fora da rodada diária e mesmo com a geração pausada.</p>
        {atCeiling && <ReviewCeilingWarning className="mt-4" />}
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={retrying !== null}
        type="info"
        title={`Tentar de novo a pauta “${retrying?.topic ?? ''}”?`}
        confirmText="Tentar de novo"
        onCancel={() => setRetrying(null)}
        onConfirm={() => confirmStopped(retrying, setRetrying, retry)}
        onAfterClose={focusAfterConfirm}
      >
        <p>
          A pauta volta a aguardar na mesma posição da fila, sem a produção que parou. Nada é
          produzido agora: use “Produzir agora” ou espere a rodada diária, e a produção recomeça do
          zero.
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={discarding !== null}
        type="danger"
        title={`Descartar a pauta “${discarding?.topic ?? ''}”?`}
        confirmText="Descartar"
        confirmButtonProps={dangerConfirmButtonProps}
        onCancel={() => setDiscarding(null)}
        onConfirm={() => confirmStopped(discarding, setDiscarding, discard)}
        onAfterClose={focusAfterConfirm}
      >
        <p>
          A pauta continua listada, mas não volta a ser produzida. O descarte não pode ser desfeito.
        </p>
      </ConfirmDialog>
    </div>
  );
}
