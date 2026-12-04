// Total do mês e totais por tipo de conteúdo (workspace#167, R3), no molde dos cartões do
// `AnalyticDashboard` do Ecme já portados em `AudienceMetrics` (#548): o valor é um `<p>` com
// a classe `.h3`, não título. Sem estado: serve ao Server Component da página.
import Card from '@/components/ui/Card';
import type { KindTotal } from '@/domain/generation/generation-kinds.ts';

import { formatUsd, unknownRunsText } from './generationCost.ts';

export type CostTotals = { knownCostUsd: number; runCount: number; unknownCostRunCount: number };

function UnknownNote({ count }: { count: number }) {
  if (count === 0) return null;
  return <p className="text-sm">Fora da soma: {unknownRunsText(count)}.</p>;
}

export function GenerationCostSummary({
  total,
  kinds,
  month,
}: {
  total: CostTotals;
  kinds: KindTotal[];
  /** Mês por extenso ("dezembro de 2026"). */
  month: string;
}) {
  return (
    <div className="flex flex-col gap-4 md:flex-row">
      <Card className="md:w-1/3">
        <div className="mb-4 text-base">Total do mês</div>
        <p className="h3 mb-1 tabular-nums" data-testid="generation-cost-total">
          {formatUsd(total.knownCostUsd)}
        </p>
        <p className="text-sm">{month}</p>
        <UnknownNote count={total.unknownCostRunCount} />
      </Card>
      <Card className="flex-1">
        <div className="mb-4 text-base" id="generation-cost-kinds">
          Por tipo de conteúdo
        </div>
        <ul aria-labelledby="generation-cost-kinds" className="space-y-2">
          {kinds.map((kind) => (
            <li key={kind.kind} className="flex flex-wrap items-baseline justify-between gap-2">
              <span>{kind.kind}</span>
              <span className="text-right">
                <span className="font-semibold tabular-nums">{formatUsd(kind.knownCostUsd)}</span>
                {kind.unknownCostRunCount > 0 && (
                  <span className="block text-sm">
                    + {unknownRunsText(kind.unknownCostRunCount)}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
