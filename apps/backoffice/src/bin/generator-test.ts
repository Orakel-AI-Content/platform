import type { TestCallResponse } from '@orakel/generator-contract';

import {
  testCall,
  type GeneratorClientOptions,
  type GeneratorResult,
} from '../domain/generator/client.ts';
import { getEnv, type Env } from '../env.ts';
import { runProcess } from './run-process.ts';

/** Pedido fixo e curto: o comando prova o canal, não a qualidade do texto. */
export const GENERATOR_TEST_PROMPT = 'Responda apenas: o motor está no ar.';

export type GeneratorTestEnv = Pick<Env, 'GENERATOR_SERVICE_URL' | 'GENERATOR_SERVICE_TOKEN'>;

export type GeneratorTestOutcome =
  { ok: true; response: TestCallResponse } | { ok: false; message: string };

export type CallGenerator = (
  options: GeneratorClientOptions,
  prompt: string,
) => Promise<GeneratorResult<TestCallResponse>>;

/**
 * Faz a chamada de teste ao motor com o endereço e a credencial do ambiente. As duas variáveis
 * são opcionais no boot (o motor ainda pode não estar no compose), então quem as exige é o
 * comando, citando o nome da que falta e nunca o valor.
 */
export async function runGeneratorTest(
  env: GeneratorTestEnv,
  call: CallGenerator = testCall,
): Promise<GeneratorTestOutcome> {
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = env;
  if (baseUrl === undefined || token === undefined) {
    const missing = [
      baseUrl === undefined ? 'GENERATOR_SERVICE_URL' : undefined,
      token === undefined ? 'GENERATOR_SERVICE_TOKEN' : undefined,
    ].filter((name) => name !== undefined);
    return { ok: false, message: `defina ${missing.join(' e ')} para chamar o motor` };
  }
  const result = await call({ baseUrl, token }, GENERATOR_TEST_PROMPT);
  return result.ok
    ? { ok: true, response: result.value }
    : { ok: false, message: result.error.message };
}

// Comando de diagnóstico (workspace#182), rodado no container do Backoffice: pede ao motor uma
// chamada de teste ao LLM e imprime o texto devolvido. Sai com 1 se o motor não respondeu,
// recusou a credencial ou respondeu fora do contrato.
//
//   node src/bin/generator-test.ts
if (import.meta.main) {
  await runProcess('backoffice-generator-test', async (logger) => {
    const outcome = await runGeneratorTest(getEnv());
    if (!outcome.ok) throw new Error(`chamada de teste ao motor falhou: ${outcome.message}`);
    const { text, model, usage } = outcome.response;
    logger.info({ model, usage }, `o motor respondeu: ${text}`);
  });
  // O fetch do Node não fecha o socket que ainda estava conectando quando o prazo aborta a
  // chamada: ele seguraria o processo até o prazo de conexão do undici (10 s). Com a resposta
  // já dada, sai na hora, com o código que o runProcess definiu.
  process.exit();
}
