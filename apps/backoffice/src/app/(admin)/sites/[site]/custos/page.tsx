import { GenerationCostHeader } from '@/components/generation/GenerationCostHeader';
import { GenerationCostSummary } from '@/components/generation/GenerationCostSummary';
import { GenerationCostTable } from '@/components/generation/GenerationCostTable';
import { formatCostMonth } from '@/components/generation/generationCost.ts';
import AdaptiveCard from '@/components/shared/AdaptiveCard';
import { EmptyState } from '@/components/shared/EmptyState';
import { PageTrail } from '@/components/shared/PageHeader';
import { siteTrail } from '@/components/shared/trail.ts';
import Alert from '@/components/ui/Alert';
import {
  currentCostMonth,
  parseCostMonth,
  readGenerationCost,
  recentCostMonths,
} from '@/domain/generation/generation-kinds.ts';
import { getEnv } from '@/env.ts';

import { sitePageContext } from '../editorial-page.tsx';
import { generationDetailAction } from './actions.ts';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Custo da geração' };

type SearchParams = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Cliente do motor, ou nulo quando ele não está configurado neste ambiente. */
function generatorOptions() {
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  return baseUrl === undefined || token === undefined ? null : { baseUrl, token };
}

/**
 * Custo da geração do site (workspace#167, R2 e R3): no mês de `?mes=AAAA-MM` (sem ele, ou
 * inválido, o atual; em UTC, como o motor soma), o total em dólares, os totais por tipo de
 * conteúdo e a lista das gerações, todos da mesma resposta do motor. Ler é `site.read` (o
 * `sitePageContext` confere). Com o motor fora do ar, a trilha, o título e o seletor ficam, e o
 * aviso de custo indisponível ocupa o lugar dos números. Cabeçalho no molde da Audiência e a
 * lista no cartão do template, como as demais listas do site. O detalhe de uma linha abre num
 * painel lateral, lido sob demanda pela Server Action com o site (#1127).
 */
export default async function GenerationCostPage({
  params,
  searchParams,
}: { params: Promise<{ site: string }> } & SearchParams) {
  const { site: siteId } = await params;
  const now = new Date();
  const month = parseCostMonth((await searchParams).mes, now);
  const context = await sitePageContext(siteId);
  if (!context.ok) return context.render;
  const { site } = context.value;
  const cost = await readGenerationCost(generatorOptions(), site.id, month);
  const monthLabel = formatCostMonth(month);

  return (
    <section aria-labelledby="generation-cost-title" className="list-width space-y-4">
      <PageTrail items={siteTrail(site, 'Custo da geração')} />
      <GenerationCostHeader
        titleId="generation-cost-title"
        months={recentCostMonths(now, month)}
        selectedMonth={month}
        currentMonth={currentCostMonth(now)}
      />
      {cost === null ? (
        <Alert type="warning" showIcon duration={0} title="Custo indisponível">
          O motor de geração não respondeu, então o custo de {monthLabel} não pôde ser lido. Tente
          de novo em alguns minutos.
        </Alert>
      ) : cost.rows.length === 0 ? (
        <EmptyState>Nenhuma geração em {monthLabel}.</EmptyState>
      ) : (
        <>
          <GenerationCostSummary total={cost.total} kinds={cost.kinds} month={monthLabel} />
          <AdaptiveCard>
            <div className="flex flex-col gap-4">
              <h2 id="generation-cost-list" className="text-lg font-semibold">
                Gerações de {monthLabel}
              </h2>
              <GenerationCostTable
                rows={cost.rows}
                loadDetail={generationDetailAction.bind(null, site.id)}
                labelledBy="generation-cost-list"
              />
            </div>
          </AdaptiveCard>
        </>
      )}
    </section>
  );
}
