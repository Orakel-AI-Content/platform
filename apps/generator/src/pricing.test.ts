import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LLM_MODEL } from './env.ts';
import {
  costUsd,
  costWithSearchesUsd,
  IMAGE_PRICE_USD,
  imageCostUsd,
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

describe('preços da OpenAI e do OpenRouter', () => {
  it('cobra US$ 2 e US$ 10 por milhão de tokens no gpt-6.2-sol da OpenAI', () => {
    // 100.000 × 2 / 1.000.000 + 20.000 × 10 / 1.000.000 = 0,2 + 0,2 = 0,4.
    expect(
      costUsd('openai:gpt-6.2-sol', { inputTokens: 100_000, outputTokens: 20_000 }),
    ).toBeCloseTo(0.4, 12);
    // Entrada de 12.000 e saída de 3.000: 0,024 + 0,03 = 0,054.
    expect(costUsd('openai:gpt-6.2-sol', { inputTokens: 12_000, outputTokens: 3_000 })).toBeCloseTo(
      0.054,
      12,
    );
  });

  it('cobra US$ 0,75 e US$ 3,75 por milhão de tokens no gemini-4-hydrogen do OpenRouter', () => {
    // 2.000.000 × 0,75 / 1.000.000 + 400.000 × 3,75 / 1.000.000 = 1,5 + 1,5 = 3.
    expect(
      costUsd('openrouter:google/gemini-4-hydrogen', {
        inputTokens: 2_000_000,
        outputTokens: 400_000,
      }),
    ).toBeCloseTo(3, 12);
  });

  it('aplica a faixa longa da OpenAI a partir de 272.001 tokens de entrada', () => {
    // No limite: 272.000 × 2 / 1.000.000 + 1.000 × 10 / 1.000.000 = 0,544 + 0,01 = 0,554.
    expect(
      costUsd('openai:gpt-6.2-sol', { inputTokens: 272_000, outputTokens: 1_000 }),
    ).toBeCloseTo(0.554, 12);
    // Um token acima: 272.001 × 4 / 1.000.000 + 1.000 × 15 / 1.000.000 = 1,088004 + 0,015.
    expect(
      costUsd('openai:gpt-6.2-sol', { inputTokens: 272_001, outputTokens: 1_000 }),
    ).toBeCloseTo(1.103004, 12);
  });

  it('aplica a faixa longa do claude-haiku-5.5 do OpenRouter a partir de 100.001 tokens', () => {
    const model = 'openrouter:anthropic/claude-haiku-5.5';
    expect(costUsd(model, { inputTokens: 100_000, outputTokens: 0 })).toBeCloseTo(0.01, 12);
    expect(costUsd(model, { inputTokens: 100_001, outputTokens: 0 })).toBeCloseTo(0.0500005, 12);
  });

  it('modelo dos dois provedores fora da tabela fica com custo desconhecido (null)', () => {
    const usage = { inputTokens: 100, outputTokens: 100 };
    expect(costUsd('openai:gpt-outro', usage)).toBeNull();
    expect(costUsd('openrouter:openai/gpt-outro', usage)).toBeNull();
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

  it('soma ao custo dos tokens US$ 10 por 1.000 buscas da OpenAI', () => {
    const usage = { inputTokens: 2_000_000, outputTokens: 500_000 };
    expect(costWithSearchesUsd('plano', usage, { provider: 'openai', count: 3 }, TABLE)).toBe(
      13.53,
    );
    expect(WEB_SEARCH_PRICE_USD.openai).toBe(0.01);
  });

  it('com a OpenAI e o modelo sem preço, fica desconhecido (null)', () => {
    expect(
      costWithSearchesUsd(
        'openai:outro',
        { inputTokens: 1, outputTokens: 1 },
        { provider: 'openai', count: 2 },
      ),
    ).toBeNull();
  });

  it('soma ao custo dos tokens US$ 0,007 por busca do OpenRouter', () => {
    const usage = { inputTokens: 2_000_000, outputTokens: 500_000 };
    expect(
      costWithSearchesUsd('plano', usage, { provider: 'openrouter', count: 3 }, TABLE),
    ).toBeCloseTo(13.5 + 0.021, 9);
    expect(WEB_SEARCH_PRICE_USD.openrouter).toBe(0.007);
  });

  it('com o OpenRouter e o modelo sem preço, fica desconhecido (null)', () => {
    expect(
      costWithSearchesUsd(
        'openrouter:fornecedor/outro',
        { inputTokens: 1, outputTokens: 1 },
        { provider: 'openrouter', count: 2 },
      ),
    ).toBeNull();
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

describe('imageCostUsd', () => {
  const IMAGES = { 'teste:imagem': 0.04 };

  it('cobra o preço por imagem vezes as imagens devolvidas', () => {
    expect(imageCostUsd('teste:imagem', 1, IMAGES)).toBe(0.04);
    expect(imageCostUsd('teste:imagem', 3, IMAGES)).toBeCloseTo(0.12, 12);
  });

  it('a imagem do fixture custa zero, e não desconhecido', () => {
    expect(IMAGE_PRICE_USD).toHaveProperty(['fixture']);
    expect(imageCostUsd('fixture', 1)).toBe(0);
  });

  it('cobra US$ 0,0336 por imagem do modelo do Google da tabela', () => {
    expect(imageCostUsd('google:gemini-nano-banana-2.1', 1)).toBe(0.0336);
    expect(imageCostUsd('google:gemini-nano-banana-2.1', 2)).toBeCloseTo(0.0672, 12);
  });

  it('tem o preço de reserva dos dois modelos do OpenRouter', () => {
    expect(imageCostUsd('openrouter:google/gemini-nano-banana-2.1', 1)).toBe(0.0336);
    expect(imageCostUsd('openrouter:black-forest-labs/flux-3-1-image', 1)).toBe(0.0075);
    expect(imageCostUsd('openrouter:black-forest-labs/flux-3-1-image', 2)).toBeCloseTo(0.015, 12);
    expect(imageCostUsd('openrouter:outro/modelo', 1)).toBeNull();
  });

  it('cada modelo do OpenRouter na tabela traz o endereço da fonte e a data da consulta', () => {
    const source = readFileSync(new URL('./pricing.ts', import.meta.url), 'utf8');
    for (const model of ['google/gemini-nano-banana-2.1', 'black-forest-labs/flux-3-1-image']) {
      const entry = source.indexOf(`'openrouter:${model}'`);
      const comment = source.slice(source.lastIndexOf('https://', entry), entry);
      expect(comment).toContain(`https://openrouter.ai/${model}, consultado em 2026-12-08.`);
    }
  });

  it('modelo do Google fora da tabela fica com custo desconhecido (null)', () => {
    expect(imageCostUsd('google:gemini-outro-modelo', 1)).toBeNull();
  });

  it('devolve desconhecido (null), e não zero, para modelo de imagem fora da tabela', () => {
    expect(imageCostUsd('teste:outro', 1, IMAGES)).toBeNull();
    expect(imageCostUsd('teste:imagem', 1)).toBeNull();
  });
});
