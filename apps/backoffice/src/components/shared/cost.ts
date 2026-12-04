// Formato do custo da geração (workspace#167), comum às telas de custo: a revisão do artigo
// (#1125), o histórico do site (#1126) e o detalhe de uma geração (#1127). Em dólares, como o
// provedor cobra e o motor soma, sem conversão (decisão do refinamento). Custo de LLM fica abaixo
// de um centavo por execução: de 2 a 4 casas, para não virar "US$ 0,00". Sem React: serve a
// Server e Client Components.

/** Texto do custo que o motor não pôde calcular: nunca aparece como zero. */
export const UNKNOWN_COST = 'custo desconhecido';

const USD = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

/** Um valor em dólares: "US$ 0,0123". */
export function formatUsd(value: number): string {
  return USD.format(value);
}

/** Soma do custo conhecido e quantas execuções ficaram fora dela, como o motor devolve. */
export type CostTotals = { knownCostUsd: number; runCount: number; unknownCostRunCount: number };

/**
 * Um total (de etapa, produção ou artigo): o valor quando todo custo é conhecido; "custo
 * desconhecido" quando nenhum é; o conhecido mais "custo desconhecido" quando só parte é.
 */
export function formatCostTotals({
  knownCostUsd,
  runCount,
  unknownCostRunCount,
}: CostTotals): string {
  if (unknownCostRunCount === 0) return formatUsd(knownCostUsd);
  if (unknownCostRunCount >= runCount) return UNKNOWN_COST;
  return `${formatUsd(knownCostUsd)} + ${UNKNOWN_COST}`;
}
