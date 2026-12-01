import { describe, expect, it, vi } from 'vitest';

import { GENERATOR_TEST_PROMPT, runGeneratorTest, type CallGenerator } from './generator-test.ts';

const TOKEN = 't'.repeat(32);
const env = { GENERATOR_SERVICE_URL: 'http://generator:8080', GENERATOR_SERVICE_TOKEN: TOKEN };
const response = {
  text: 'O motor está no ar.',
  model: 'fixture',
  usage: { inputTokens: 5, outputTokens: 5 },
};

describe('runGeneratorTest', () => {
  it('chama o motor com o endereço, a credencial e o pedido fixo', async () => {
    const call = vi.fn<CallGenerator>(() => Promise.resolve({ ok: true, value: response }));
    expect(await runGeneratorTest(env, call)).toEqual({ ok: true, response });
    expect(call).toHaveBeenCalledWith(
      { baseUrl: 'http://generator:8080', token: TOKEN },
      GENERATOR_TEST_PROMPT,
    );
  });

  it('repassa a mensagem da falha do cliente', async () => {
    const call = vi.fn<CallGenerator>(() =>
      Promise.resolve({
        ok: false,
        error: {
          kind: 'unauthorized',
          message: 'o motor recusou a credencial do Backoffice (HTTP 401)',
        },
      }),
    );
    expect(await runGeneratorTest(env, call)).toEqual({
      ok: false,
      message: 'o motor recusou a credencial do Backoffice (HTTP 401)',
    });
  });

  it.each([
    [{ GENERATOR_SERVICE_URL: undefined }, 'defina GENERATOR_SERVICE_URL para chamar o motor'],
    [{ GENERATOR_SERVICE_TOKEN: undefined }, 'defina GENERATOR_SERVICE_TOKEN para chamar o motor'],
    [
      { GENERATOR_SERVICE_URL: undefined, GENERATOR_SERVICE_TOKEN: undefined },
      'defina GENERATOR_SERVICE_URL e GENERATOR_SERVICE_TOKEN para chamar o motor',
    ],
  ])('sem variável (%o) não chama o motor e cita o nome', async (missing, message) => {
    const call = vi.fn<CallGenerator>();
    expect(await runGeneratorTest({ ...env, ...missing }, call)).toEqual({ ok: false, message });
    expect(call).not.toHaveBeenCalled();
  });
});
