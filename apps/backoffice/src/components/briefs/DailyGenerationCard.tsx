'use client';

import { useRouter } from 'next/navigation';
import { useId } from 'react';
import * as z from 'zod';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import { SchemaForm } from '@/components/forms/SchemaForm';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import AdaptiveCard from '@/components/shared/AdaptiveCard';
import { SECTION_HINT_CLASS } from '@/components/shared/sectionText.ts';
import type { LastRound } from '@/domain/briefs/daily-round.ts';
import type { Pace } from '@/domain/briefs/pace.ts';

// Cartão "Geração diária" da tela Pautas (workspace#170, R1 e R3): o ritmo do site (estado,
// quantidade por dia e teto da fila de revisão) e o desfecho da última rodada. Com
// content.write, quantidade e teto viram o `SchemaForm` em cartão e o rodapé ganha "Pausar
// geração" ou "Retomar geração"; sem ela, o mesmo texto num cartão sem ações. O schema só
// antecipa a validação do domínio. Sem polling: a rodada é diária, e a tela relê ao recarregar.

const COUNT_MESSAGE = 'Informe um número inteiro, zero ou mais';
const count = z.number({ error: COUNT_MESSAGE }).int(COUNT_MESSAGE).min(0, COUNT_MESSAGE);

const PaceSchema = z.object({ dailyCount: count, reviewQueueLimit: count });

const LABELS = {
  dailyCount: 'Artigos por dia',
  reviewQueueLimit: 'Teto da fila de revisão',
};

const HINTS = {
  dailyCount: 'Quantas pautas da fila a rodada diária dispara.',
  reviewQueueLimit: 'Com a fila de revisão nesse número ou acima, a rodada não dispara.',
};

export type DailyGenerationActions = {
  save: (value: unknown) => Promise<EntityFormResult>;
  setPaused: (paused: boolean) => Promise<ActionResult>;
};

const disparadas = (n: number) => (n === 1 ? '1 pauta disparada' : `${n} pautas disparadas`);

/** O desfecho da rodada numa frase: quantas pautas e, quando nada foi gerado, o motivo. */
export function roundOutcome(round: LastRound): string {
  switch (round.result) {
    case 'gerou':
      return `${disparadas(round.dispatchedCount)}.`;
    case 'pautas_insuficientes':
      return `${disparadas(round.dispatchedCount)}; faltam pautas.`;
    case 'teto':
      return 'Nada gerado: fila de revisão no teto.';
    case 'sem_pautas':
      return 'Nada gerado: faltam pautas.';
    case 'pausada':
      return 'Nada gerado: geração pausada.';
    case 'falha_motor':
      return round.dispatchedCount > 0
        ? `${disparadas(round.dispatchedCount)}; depois, o motor não respondeu.`
        : 'Nada gerado: o motor não respondeu.';
    case 'em_andamento':
      return 'Rodada em andamento.';
  }
}

/** `AAAA-MM-DD` (dia de São Paulo) como `DD/MM/AAAA`, sem passar por fuso. */
function formatDay(day: string): string {
  const [year, month, date] = day.split('-');
  return `${date}/${month}/${year}`;
}

export function DailyGenerationCard({
  pace,
  lastRound,
  canWrite,
  actions,
}: {
  pace: Pace;
  /** Rodada mais recente do site; `null` se nenhuma passou por ele. */
  lastRound: LastRound | null;
  canWrite: boolean;
  /** Ações ligadas ao site pela página; só com content.write. */
  actions?: DailyGenerationActions;
}) {
  const router = useRouter();
  const titleId = useId();

  const intro = (
    <>
      <h2 id={titleId} className="text-lg">
        Geração diária
      </h2>
      <p className={SECTION_HINT_CLASS}>
        Uma vez por dia, a rodada dispara a produção das primeiras pautas que aguardam na fila.
      </p>
      <p className="text-sm">
        Estado: <strong>{pace.paused ? 'Pausada' : 'Ativa'}</strong>
      </p>
      {!canWrite && (
        <>
          <p className="text-sm">
            Artigos por dia: <strong className="tabular-nums">{pace.dailyCount}</strong>
          </p>
          <p className="text-sm">
            Teto da fila de revisão:{' '}
            <strong className="tabular-nums">{pace.reviewQueueLimit}</strong>
          </p>
        </>
      )}
      <p className="text-sm">
        {lastRound === null ? (
          'Nenhuma rodada aconteceu ainda.'
        ) : (
          <>
            Última rodada, em <strong>{formatDay(lastRound.day)}</strong>: {roundOutcome(lastRound)}
          </>
        )}
      </p>
    </>
  );

  if (!canWrite || actions === undefined) {
    return (
      <section aria-labelledby={titleId}>
        <AdaptiveCard bodyClass="space-y-3">{intro}</AdaptiveCard>
      </section>
    );
  }

  const outcome = (result: EntityFormResult | ActionResult) => {
    if (!result.ok) {
      return 'issues' in result && result.issues.length > 0
        ? result.issues
        : [{ path: [], message: result.message }];
    }
    router.refresh();
    return { success: result.message };
  };

  return (
    <section aria-labelledby={titleId}>
      <SchemaForm
        schema={PaceSchema}
        defaultValues={{ dailyCount: pace.dailyCount, reviewQueueLimit: pace.reviewQueueLimit }}
        labels={LABELS}
        hints={HINTS}
        sideBySide={[['dailyCount', 'reviewQueueLimit']]}
        card={{
          intro,
          extra: pace.paused
            ? {
                label: 'Retomar geração',
                pendingLabel: 'Retomando…',
                run: async () => outcome(await actions.setPaused(false)),
              }
            : {
                label: 'Pausar geração',
                pendingLabel: 'Pausando…',
                run: async () => outcome(await actions.setPaused(true)),
              },
        }}
        submitLabel="Salvar"
        pendingLabel="Salvando…"
        onSubmit={async (value) => outcome(await actions.save(value))}
      />
    </section>
  );
}
