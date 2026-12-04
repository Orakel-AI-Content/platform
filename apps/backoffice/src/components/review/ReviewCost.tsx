import type { ArticleCost, StageCost } from '@orakel/generator-contract';
import { useId } from 'react';

import { formatCostTotals } from '@/components/shared/cost.ts';
import { SECTION_HINT_CLASS, SECTION_TITLE_CLASS } from '@/components/shared/sectionText.ts';
import { formatDateTime } from '@/components/shared/siteLabels.ts';
import Alert from '@/components/ui/Alert';
import Card from '@/components/ui/Card';

// Custo do artigo na revisão (#1125, workspace#167): o total em dólares e uma linha por etapa,
// com as tentativas e o custo dela, como o motor registrou. O contrato garante que o total é a
// soma das etapas. Custo não calculado é "custo desconhecido", nunca US$ 0 (`formatCostTotals`).
// Com mais de uma produção do mesmo conteúdo, as etapas ficam agrupadas pela data do pedido. O
// motor fora do ar ou não configurado só tira este bloco: ele avisa, e o resto da revisão segue.
// No padrão do `ReviewOpinion` (Card do Ecme, `h2` de seção, lista com divisórias), sem
// `'use client'`. As etapas aparecem pelo id que o motor devolve: o Backoffice não tem rótulo
// para elas.

/** O que a página leu do motor (ver `revisao/[id]/article-cost.ts`). */
export type ReviewCostState =
  | { state: 'unavailable' }
  /** O motor não tem produção que tenha entregado este conteúdo (à mão ou pelo caminho antigo). */
  | { state: 'none' }
  | { state: 'cost'; cost: ArticleCost };

const UNAVAILABLE =
  'Custo indisponível: o motor de geração não respondeu ou não está configurado neste ambiente. O resto da revisão funciona normalmente.';
const NONE = 'Não há custo de geração registrado: este conteúdo não foi produzido pelo motor.';

const attempts = (count: number) => `${String(count)} ${count === 1 ? 'tentativa' : 'tentativas'}`;

/** As etapas de uma produção, com tentativas e custo; também no detalhe da geração (#1127). */
export function StageCostList({ stages, label }: { stages: StageCost[]; label: string }) {
  return (
    <ul aria-label={label} className="divide-y divide-gray-200 dark:divide-gray-700">
      {stages.map((stage) => (
        <li key={stage.stageId} className="flex items-baseline gap-2 py-2 text-sm">
          <span className="flex-1 font-semibold text-gray-900 wrap-anywhere dark:text-gray-100">
            {stage.stageId}
          </span>
          <span className="shrink-0">{attempts(stage.attempts)}</span>
          <span className="w-44 shrink-0 text-right font-bold text-gray-900 tabular-nums dark:text-gray-100">
            {formatCostTotals(stage)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ReviewCost({ cost, timeZone }: { cost: ReviewCostState; timeZone: string }) {
  const id = useId();
  return (
    <Card>
      <section aria-labelledby={`${id}-title`} className="space-y-3">
        <h2 id={`${id}-title`} className={SECTION_TITLE_CLASS}>
          Custo da geração
        </h2>
        {cost.state === 'unavailable' ? (
          <Alert type="warning" showIcon duration={0}>
            <p className="text-sm">{UNAVAILABLE}</p>
          </Alert>
        ) : cost.state === 'none' ? (
          <p className={SECTION_HINT_CLASS}>{NONE}</p>
        ) : (
          <>
            <p className={SECTION_HINT_CLASS}>
              Quanto o motor gastou para produzir este artigo, em dólares, por etapa.
            </p>
            <p className="flex items-baseline gap-2 text-sm">
              <span className="flex-1 font-semibold">Total</span>
              <span className="text-base font-bold text-gray-900 tabular-nums dark:text-gray-100">
                {formatCostTotals(cost.cost)}
              </span>
            </p>
            {cost.cost.productions.length === 1 ? (
              <StageCostList stages={cost.cost.productions[0]!.stages} label="Etapas" />
            ) : (
              cost.cost.productions.map((production) => {
                const requested = formatDateTime(new Date(production.requestedAt), timeZone);
                return (
                  <div key={production.productionId} className="space-y-1">
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      Produção pedida em {requested}
                    </h3>
                    <StageCostList
                      stages={production.stages}
                      label={`Etapas da produção de ${requested}`}
                    />
                  </div>
                );
              })
            )}
          </>
        )}
      </section>
    </Card>
  );
}
