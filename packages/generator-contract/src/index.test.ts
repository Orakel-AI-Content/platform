import { describe, expect, it } from 'vitest';

import {
  CONTRACT_VERSION,
  ERROR_CODES,
  ErrorResponseSchema,
  HealthSchema,
  TestCallRequestSchema,
  TestCallResponseSchema,
} from './index.ts';

describe('saúde', () => {
  it('aceita o motor no ar com versão e versão do contrato', () => {
    const parsed = HealthSchema.safeParse({
      status: 'ok',
      version: '2026.12.01-1',
      contractVersion: CONTRACT_VERSION,
    });
    expect(parsed.success).toBe(true);
  });

  it('recusa versão do contrato diferente ou versão vazia', () => {
    expect(HealthSchema.safeParse({ status: 'ok', version: 'x', contractVersion: 2 }).success).toBe(
      false,
    );
    expect(HealthSchema.safeParse({ status: 'ok', version: '', contractVersion: 1 }).success).toBe(
      false,
    );
  });
});

describe('pedido da chamada de teste', () => {
  it('aceita um prompt', () => {
    expect(TestCallRequestSchema.parse({ prompt: '  Diga olá.  ' })).toEqual({
      prompt: 'Diga olá.',
    });
  });

  it('recusa prompt vazio, só espaços ou longo demais', () => {
    expect(TestCallRequestSchema.safeParse({ prompt: '' }).success).toBe(false);
    expect(TestCallRequestSchema.safeParse({ prompt: '   ' }).success).toBe(false);
    expect(TestCallRequestSchema.safeParse({ prompt: 'a'.repeat(4001) }).success).toBe(false);
  });
});

describe('resposta da chamada de teste', () => {
  it('traz o texto, o modelo usado e o uso em tokens', () => {
    const parsed = TestCallResponseSchema.safeParse({
      text: 'Olá.',
      model: 'claude-haiku-5-5',
      usage: { inputTokens: 12, outputTokens: 3 },
    });
    expect(parsed.success).toBe(true);
  });

  it('recusa resposta sem modelo ou com tokens negativos', () => {
    expect(
      TestCallResponseSchema.safeParse({
        text: 'Olá.',
        usage: { inputTokens: 12, outputTokens: 3 },
      }).success,
    ).toBe(false);
    expect(
      TestCallResponseSchema.safeParse({
        text: 'Olá.',
        model: 'claude-haiku-5-5',
        usage: { inputTokens: -1, outputTokens: 3 },
      }).success,
    ).toBe(false);
  });
});

describe('erro', () => {
  it.each(ERROR_CODES)('aceita o código %s com mensagem', (code) => {
    expect(ErrorResponseSchema.safeParse({ error: { code, message: 'falhou' } }).success).toBe(
      true,
    );
  });

  it('recusa código desconhecido ou mensagem vazia', () => {
    expect(
      ErrorResponseSchema.safeParse({ error: { code: 'teapot', message: 'falhou' } }).success,
    ).toBe(false);
    expect(
      ErrorResponseSchema.safeParse({ error: { code: 'internal', message: '' } }).success,
    ).toBe(false);
  });
});
