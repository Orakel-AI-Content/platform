// Chamada de teste ao LLM (workspace#182, R2 e R4): pede um texto curto ao modelo resolvido no
// boot e devolve texto, modelo e uso no formato do @orakel/generator-contract. Uma tentativa só
// (maxRetries: 0) e prazo menor que o do cliente do Backoffice (4 s), para o motor responder
// provider_unavailable antes de o cliente desistir.
//
// A mensagem do provedor nunca é repassada nem logada: o log leva só o tipo e o status HTTP.
import {
  TestCallRequestSchema,
  TestCallResponseSchema,
  type ErrorCode,
  type TestCallResponse,
} from '@orakel/generator-contract';
import { APICallError, generateText } from 'ai';
import type { Logger } from 'pino';
import type { ResolvedModel } from '../llm/model.ts';

export const TEST_CALL_PATH = '/v1/test-call';

/** Prazo da chamada ao provedor; abaixo dos 4 s do GENERATOR_TIMEOUT_MS do Backoffice. */
export const PROVIDER_TIMEOUT_MS = 3000;

/** Teto de saída: a chamada de teste só prova o caminho, não gera texto longo. */
export const MAX_OUTPUT_TOKENS = 200;

export type TestCallOptions = { timeoutMs?: number; logger?: Logger };

export type TestCallResult =
  { ok: true; value: TestCallResponse } | { ok: false; code: ErrorCode; message: string };

export async function testCall(
  model: ResolvedModel,
  body: unknown,
  { timeoutMs = PROVIDER_TIMEOUT_MS, logger }: TestCallOptions = {},
): Promise<TestCallResult> {
  const request = TestCallRequestSchema.safeParse(body);
  if (!request.success) {
    return { ok: false, code: 'bad_request', message: 'Corpo inválido: envie { prompt }' };
  }

  const signal = AbortSignal.timeout(timeoutMs);
  let result;
  try {
    result = await generateText({
      model: model.languageModel,
      prompt: request.data.prompt,
      maxRetries: 0,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      abortSignal: signal,
    });
  } catch (error) {
    if (signal.aborted) {
      logger?.warn({ model: model.id, timeoutMs }, 'provedor sem resposta no prazo');
      return {
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor não respondeu em ${String(timeoutMs / 1000)} s`,
      };
    }
    if (APICallError.isInstance(error)) {
      logger?.warn({ model: model.id, statusCode: error.statusCode }, 'provedor recusou a chamada');
      const status = error.statusCode === undefined ? 'sem status' : String(error.statusCode);
      return {
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor recusou a chamada (${status})`,
      };
    }
    throw error;
  }

  const responded =
    model.provider === 'fixture' ? 'fixture' : `${model.provider}:${result.response.modelId}`;
  return {
    ok: true,
    value: TestCallResponseSchema.parse({
      text: result.text,
      model: responded,
      usage: {
        inputTokens: result.usage.inputTokens ?? 0,
        outputTokens: result.usage.outputTokens ?? 0,
      },
    }),
  };
}
