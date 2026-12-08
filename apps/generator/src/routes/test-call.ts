// Chamada de teste ao LLM (workspace#182, R2 e R4): pede um texto curto ao modelo e devolve
// texto, modelo e uso no formato do @orakel/generator-contract. Uma tentativa só (maxRetries: 0)
// e prazo menor que o do cliente do Backoffice (4 s), para o motor responder antes de o cliente
// desistir.
//
// Sem `provider` e `model` no pedido, usa o modelo padrão resolvido no boot, e a falha do
// provedor (recusa ou prazo) sai como provider_unavailable.
//
// Com os dois, testa essa escolha antes de salvar (workspace#200) e não grava nada: a escolha
// passa pela mesma conferência do salvar (llm/catalog.ts) e o modelo vem do resolvedor que o
// boot entrega, porque a chave do provedor não chega às rotas. A falha sai tipada
// (TestCallFailureSchema): provider_not_available, provider_rejected (com o status HTTP do
// provedor) ou provider_timeout. Modelo fora do catálogo é bad_request, sem chamar o provedor.
//
// A mensagem do provedor nunca é repassada nem logada: o log leva só o tipo e o status HTTP.
import {
  TEST_CALL_FAILURE_CODES,
  TestCallRequestSchema,
  TestCallResponseSchema,
  type ErrorCode,
  type TestCallFailure,
  type TestCallResponse,
} from '@orakel/generator-contract';
import { APICallError, generateText } from 'ai';
import type { Logger } from 'pino';
import { refuseChoice, type ProviderAvailability } from '../llm/catalog.ts';
import type { ResolvedModel } from '../llm/model.ts';

export const TEST_CALL_PATH = '/v1/test-call';

/** Prazo da chamada ao provedor; abaixo dos 4 s do GENERATOR_TIMEOUT_MS do Backoffice. */
export const PROVIDER_TIMEOUT_MS = 3000;

/** Teto de saída: a chamada de teste só prova o caminho, não gera texto longo. */
export const MAX_OUTPUT_TOKENS = 200;

/** O que testar uma escolha precisa do boot; sem isso, o pedido com escolha responde internal. */
export type TestCallChoiceContext = {
  /** Disponibilidade de cada provedor, já como booleano. */
  availability: ProviderAvailability;
  /** Resolve o modelo escolhido (formato do LLM_MODEL) com a chave que só o boot tem. */
  resolveModel: (modelId: string) => ResolvedModel;
};

export type TestCallOptions = {
  timeoutMs?: number;
  logger?: Logger | undefined;
  choice?: TestCallChoiceContext | undefined;
};

/** Falha da chamada com escolha, no formato do contrato. */
export type TestCallChoiceFailure = TestCallFailure['error'];

export type TestCallResult =
  | { ok: true; value: TestCallResponse }
  | { ok: false; code: ErrorCode; message: string }
  | ({ ok: false } & TestCallChoiceFailure);

/** A falha é a da escolha testada (TestCallFailureSchema), e não um erro comum? */
export function isChoiceFailure(
  result: Exclude<TestCallResult, { ok: true }>,
): result is { ok: false } & TestCallChoiceFailure {
  return (TEST_CALL_FAILURE_CODES as readonly string[]).includes(result.code);
}

export async function testCall(
  defaultModel: ResolvedModel,
  body: unknown,
  { timeoutMs = PROVIDER_TIMEOUT_MS, logger, choice }: TestCallOptions = {},
): Promise<TestCallResult> {
  const request = TestCallRequestSchema.safeParse(body);
  if (!request.success) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'Corpo inválido: envie { prompt } ou { prompt, provider, model }',
    };
  }

  const { prompt, provider, model: chosen } = request.data;
  const withChoice = provider !== undefined && chosen !== undefined;
  let model = defaultModel;
  if (withChoice) {
    if (choice === undefined) {
      return { ok: false, code: 'internal', message: 'Teste de escolha não disponível' };
    }
    const refusal = refuseChoice(choice.availability, provider, chosen);
    if (refusal === 'provider_unavailable') {
      return {
        ok: false,
        code: 'provider_not_available',
        message: `Provedor indisponível: ${provider}`,
      };
    }
    if (refusal === 'model_not_in_catalog') {
      return { ok: false, code: 'bad_request', message: `Modelo fora do catálogo de ${provider}` };
    }
    model = choice.resolveModel(chosen);
  }

  const signal = AbortSignal.timeout(timeoutMs);
  let result;
  try {
    result = await generateText({
      model: model.languageModel,
      prompt,
      maxRetries: 0,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      abortSignal: signal,
    });
  } catch (error) {
    if (signal.aborted) {
      logger?.warn({ model: model.id, timeoutMs }, 'provedor sem resposta no prazo');
      return {
        ok: false,
        code: withChoice ? 'provider_timeout' : 'provider_unavailable',
        message: `O provedor não respondeu em ${String(timeoutMs / 1000)} s`,
      };
    }
    if (APICallError.isInstance(error)) {
      logger?.warn({ model: model.id, statusCode: error.statusCode }, 'provedor recusou a chamada');
      const status = error.statusCode === undefined ? 'sem status' : String(error.statusCode);
      const message = `O provedor recusou a chamada (${status})`;
      return withChoice
        ? {
            ok: false,
            code: 'provider_rejected',
            message,
            providerStatus: error.statusCode ?? null,
          }
        : { ok: false, code: 'provider_unavailable', message };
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
