import { describe, expect, it } from 'vitest';
import { DEFAULT_LLM_MODEL } from './env.ts';
import {
  costUsd,
  costWithSearchesUsd,
  PRICING,
  WEB_SEARCH_PRICE_USD,
  type PricingTable,
} from './pricing.ts';

const TABLE: PricingTable = {
  plano: { input: 3, output: 15 },
  faixas: {
    input: 1,
    output: 5,
    longPrompt: { aboveInputTokens: 1_000, input: 2, output: 10 },
  },
};

describe('costUsd', () => {
  it('soma entrada e saída pelo preço por milhão de tokens', () => {
    expect(costUsd('plano', { inputTokens: 2_000_000, outputTokens: 500_000 }, TABLE)).toBe(13.5);
  });

  it('devolve desconhecido (null), e não zero, para modelo fora da tabela', () => {
    expect(costUsd('anthropic:outro', { inputTokens: 100, outputTokens: 100 })).toBeNull();
  });

  it('dá custo zero, e não desconhecido, para zero tokens num modelo da tabela', () => {
    expect(costUsd(DEFAULT_LLM_MODEL, { inputTokens: 0, outputTokens: 0 })).toBe(0);
  });

  it('usa a faixa longa na chamada inteira só acima do limite de entrada', () => {
    expect(costUsd('faixas', { inputTokens: 1_000, outputTokens: 1_000 }, TABLE)).toBe(0.006);
    expect(costUsd('faixas', { inputTokens: 1_001, outputTokens: 1_000 }, TABLE)).toBeCloseTo(
      0.012002,
      12,
    );
  });

  it('aplica a faixa longa do modelo padrão a partir de 100.001 tokens de entrada', () => {
    expect(costUsd(DEFAULT_LLM_MODEL, { inputTokens: 100_000, outputTokens: 0 })).toBeCloseTo(
      0.01,
      12,
    );
    expect(costUsd(DEFAULT_LLM_MODEL, { inputTokens: 100_001, outputTokens: 0 })).toBeCloseTo(
      0.0500005,
      12,
    );
  });
});

describe('PRICING', () => {
  it('tem preço para o modelo padrão e para o fixture', () => {
    expect(PRICING).toHaveProperty([DEFAULT_LLM_MODEL]);
    expect(PRICING).toHaveProperty(['fixture']);
    expect(costUsd('fixture', { inputTokens: 10, outputTokens: 20 })).toBe(0);
  });
});

describe('costWithSearchesUsd', () => {
  it('soma ao custo dos tokens US$ 10 por 1.000 buscas da Anthropic', () => {
    const usage = { inputTokens: 2_000_000, outputTokens: 500_000 };
    expect(costWithSearchesUsd('plano', usage, { provider: 'anthropic', count: 3 }, TABLE)).toBe(
      13.53,
    );
    expect(WEB_SEARCH_PRICE_USD.anthropic).toBe(0.01);
  });

  it('sem busca, é o custo dos tokens', () => {
    const usage = { inputTokens: 1_000, outputTokens: 1_000 };
    expect(costWithSearchesUsd('plano', usage, { provider: 'anthropic', count: 0 }, TABLE)).toBe(
      costUsd('plano', usage, TABLE),
    );
  });

  it('a busca do fixture custa zero', () => {
    expect(
      costWithSearchesUsd(
        'fixture',
        { inputTokens: 10, outputTokens: 20 },
        { provider: 'fixture', count: 4 },
      ),
    ).toBe(0);
  });

  it('fica desconhecido (null) quando o custo dos tokens é desconhecido', () => {
    expect(
      costWithSearchesUsd(
        'anthropic:outro',
        { inputTokens: 1, outputTokens: 1 },
        { provider: 'anthropic', count: 2 },
      ),
    ).toBeNull();
  });
});
