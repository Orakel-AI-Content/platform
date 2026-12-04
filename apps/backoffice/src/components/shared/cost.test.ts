import { describe, expect, it } from 'vitest';

import { formatCostTotals, formatUsd, UNKNOWN_COST } from './cost.ts';

// Custo em dólares (workspace#167): o mesmo formato em todas as telas, e o custo não calculado
// nunca como zero.

/** O Intl separa "US$" do número com espaço inseparável. */
const plain = (text: string) => text.replace(/\u00a0/g, ' ');

describe('formatUsd', () => {
  it('em dólares, com vírgula decimal e de 2 a 4 casas', () => {
    expect(plain(formatUsd(1.5))).toBe('US$ 1,50');
    expect(plain(formatUsd(0.012345))).toBe('US$ 0,0123');
    expect(plain(formatUsd(0))).toBe('US$ 0,00');
    expect(plain(formatUsd(1234.5))).toBe('US$ 1.234,50');
  });
});

describe('formatCostTotals', () => {
  it('todo custo conhecido: só o valor', () => {
    expect(
      plain(formatCostTotals({ knownCostUsd: 0.02, runCount: 3, unknownCostRunCount: 0 })),
    ).toBe('US$ 0,02');
  });

  it('nenhum custo conhecido: "custo desconhecido", nunca US$ 0', () => {
    expect(formatCostTotals({ knownCostUsd: 0, runCount: 2, unknownCostRunCount: 2 })).toBe(
      UNKNOWN_COST,
    );
  });

  it('parte conhecida: o valor mais "custo desconhecido"', () => {
    expect(
      plain(formatCostTotals({ knownCostUsd: 0.01, runCount: 3, unknownCostRunCount: 1 })),
    ).toBe('US$ 0,01 + custo desconhecido');
  });

  it('sem execução: zero, que é o custo de fato', () => {
    expect(plain(formatCostTotals({ knownCostUsd: 0, runCount: 0, unknownCostRunCount: 0 }))).toBe(
      'US$ 0,00',
    );
  });
});
