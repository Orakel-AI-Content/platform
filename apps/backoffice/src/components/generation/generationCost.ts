import type { ProductionStopReason, SiteGeneration } from '@orakel/generator-contract';

import type { StateTagColor } from '@/components/shared/siteLabels.ts';
import type { CostMonth } from '@/domain/generation/generation-kinds.ts';

// Formatação da tela "Custo da geração" (workspace#167): dólares como o motor soma, sem
// conversão; custo não calculado é "custo desconhecido", nunca zero; mês e datas em UTC.

export const UNKNOWN_COST = 'custo desconhecido';

const usd = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

/** `0.0123` → "US$ 0,0123". */
export function formatUsd(value: number): string {
  return usd.format(value).replace(/\s/g, ' ');
}

const integer = new Intl.NumberFormat('pt-BR');

/** "1 execução com custo desconhecido" / "3 execuções com custo desconhecido". */
export function unknownRunsText(count: number): string {
  return `${integer.format(count)} ${count === 1 ? 'execução' : 'execuções'} com ${UNKNOWN_COST}`;
}

const monthFormat = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
});

/** `2026-12` → "dezembro de 2026". */
export function formatCostMonth(month: CostMonth): string {
  return monthFormat.format(new Date(`${month}-01T00:00:00Z`));
}

export const STOP_REASON_LABEL: Record<ProductionStopReason, string> = {
  attempts_exhausted: 'tentativas da etapa esgotadas',
  cost_ceiling: 'teto de custo atingido',
  stalled: 'sem progresso no prazo',
};

export type GenerationState = { label: string; color: StateTagColor; reason?: string };

/** Estado de uma linha: o da produção (com o motivo, se parou) ou o desfecho da execução. */
export function generationState(line: SiteGeneration): GenerationState {
  if (line.kind === 'recipe_run') {
    return line.outcome.status === 'succeeded'
      ? { label: 'Concluída', color: 'bg-success' }
      : { label: 'Falhou', color: 'bg-error', reason: line.outcome.reason };
  }
  switch (line.status) {
    case 'queued':
      return { label: 'Na fila', color: 'bg-info' };
    case 'running':
      return { label: 'Em andamento', color: 'bg-warning' };
    case 'completed':
      return { label: 'Concluída', color: 'bg-success' };
    case 'stopped':
      return {
        label: 'Interrompida',
        color: 'bg-error',
        reason: STOP_REASON_LABEL[line.stopReason],
      };
  }
}

export type LineCost = {
  /** Custo conhecido, ou nulo quando nenhuma execução da linha tem custo calculado. */
  knownUsd: number | null;
  /** Execuções da linha com custo desconhecido, fora do valor conhecido. */
  unknownRuns: number;
};

/** Custo de uma linha: na produção, a soma das etapas; na execução, o custo dela. */
export function lineCost(line: SiteGeneration): LineCost {
  if (line.kind === 'recipe_run') {
    return { knownUsd: line.costUsd, unknownRuns: line.costUsd === null ? 1 : 0 };
  }
  const allUnknown = line.runCount > 0 && line.unknownCostRunCount === line.runCount;
  return {
    knownUsd: allUnknown ? null : line.knownCostUsd,
    unknownRuns: line.unknownCostRunCount,
  };
}
