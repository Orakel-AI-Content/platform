import {
  ErrorResponseSchema,
  MissingSectionsErrorSchema,
  RunRecipeRequestSchema,
  RunRecipeResponseSchema,
  TestCallRequestSchema,
  TestCallResponseSchema,
  type ProfileSectionId,
  type RunRecipeRequest,
  type RunRecipeResponse,
  type TestCallResponse,
} from '@orakel/generator-contract';
import type { z } from 'zod';

// Cliente do motor de geração (apps/generator), no sentido Backoffice → motor, pela rede
// interna (workspace#182). Toda resposta passa pelo @orakel/generator-contract antes de ser
// usada: o que sai do contrato vira falha, nunca é repassado. A credencial só vai no cabeçalho;
// nenhuma mensagem de falha a inclui.

/** Rota da chamada de teste no motor (#1011 serve a mesma). */
export const TEST_CALL_PATH = '/v1/test-call';

/**
 * Prazo da chamada inteira. 4 s, e não 5, para o comando de teste (boot incluído) terminar em
 * até 5 s com o motor fora do ar.
 */
export const GENERATOR_TIMEOUT_MS = 4000;

/** Rota de "executar receita" no motor, para geração e ajuste (#1023 serve a mesma). */
export const RUN_RECIPE_PATH = '/v1/run-recipe';

/**
 * Prazo de "executar receita": uma geração leva bem mais que a chamada de teste. O prazo do
 * provedor no motor fica abaixo deste, para o motor responder `provider_unavailable` antes.
 */
export const GENERATOR_RUN_TIMEOUT_MS = 90_000;

export type GeneratorClientOptions = {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

/**
 * Motivo da falha, decidido pelo status e pelo `code` do contrato, nunca pelo texto:
 * - `unreachable`: rede recusada, nome não resolvido ou prazo esgotado;
 * - `unauthorized`: o motor recusou a credencial;
 * - `contract`: a resposta não segue o contrato (inclusive em 2xx);
 * - `generator`: o motor respondeu com um erro do contrato (provedor fora do ar, interno…);
 * - `missing_sections`: a receita exige seções do perfil ausentes ou vazias, listadas em
 *   `missingSections` (só em "executar receita").
 */
export type GeneratorFailureKind = 'unreachable' | 'unauthorized' | 'contract' | 'generator';

export type GeneratorFailure =
  | { kind: GeneratorFailureKind; message: string }
  | { kind: 'missing_sections'; message: string; missingSections: ProfileSectionId[] };

export type GeneratorResult<T> = { ok: true; value: T } | { ok: false; error: GeneratorFailure };

const fail = (kind: GeneratorFailureKind, message: string): GeneratorResult<never> => ({
  ok: false,
  error: { kind, message },
});

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

type PostOptions<T> = {
  path: string;
  body: unknown;
  defaultTimeoutMs: number;
  success: z.ZodType<T>;
  /** Traduz um erro que não é de credencial; o padrão é `commonError`. */
  onError?: (status: string, payload: unknown) => GeneratorResult<never>;
};

/**
 * POST ao motor com a credencial no cabeçalho e prazo próprio. Traduz rede e prazo em
 * `unreachable`, 401 ou `code` `unauthorized` em `unauthorized` e corpo fora do contrato em
 * `contract`. O erro do contrato vai para `onError`, que decide pelo `code`.
 */
async function post<T>(
  options: GeneratorClientOptions,
  { path, body, defaultTimeoutMs, success, onError = commonError }: PostOptions<T>,
): Promise<GeneratorResult<T>> {
  const { baseUrl, token, timeoutMs = defaultTimeoutMs, fetch: doFetch = fetch } = options;
  const url = new URL(path, baseUrl);

  let response: Response;
  let payload: unknown;
  try {
    response = await doFetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    payload = await readJson(response);
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    const reason = timedOut
      ? `sem resposta em ${String(timeoutMs / 1000)} s`
      : error instanceof Error
        ? error.message
        : String(error);
    return fail('unreachable', `o motor não respondeu em ${url.origin}: ${reason}`);
  }

  const status = `HTTP ${String(response.status)}`;
  if (response.ok) {
    const parsed = success.safeParse(payload);
    if (parsed.success) return { ok: true, value: parsed.data };
    return fail('contract', `o motor respondeu fora do contrato (${status})`);
  }

  const common = ErrorResponseSchema.safeParse(payload);
  if (response.status === 401 || (common.success && common.data.error.code === 'unauthorized')) {
    return fail('unauthorized', `o motor recusou a credencial do Backoffice (${status})`);
  }
  return onError(status, payload);
}

/** Erro comum do contrato vira `generator`, com o código; o resto vira `contract`. */
function commonError(status: string, payload: unknown): GeneratorResult<never> {
  const parsed = ErrorResponseSchema.safeParse(payload);
  if (!parsed.success) {
    return fail('contract', `o motor respondeu com erro fora do contrato (${status})`);
  }
  const { code, message } = parsed.data.error;
  return fail('generator', `o motor respondeu com erro ${code} (${status}): ${message}`);
}

/** Pede ao motor a chamada de teste ao LLM e devolve texto, modelo e uso já validados. */
export async function testCall(
  options: GeneratorClientOptions,
  prompt: string,
): Promise<GeneratorResult<TestCallResponse>> {
  return post(options, {
    path: TEST_CALL_PATH,
    body: TestCallRequestSchema.parse({ prompt }),
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: TestCallResponseSchema,
  });
}

/**
 * Executa uma receita no motor, em geração ou ajuste (o `mode` do pedido decide), e devolve a
 * saída com receita, versão, modelo, uso e resumo já validados pelo contrato. A saída segue
 * `unknown`: quem consome a valida pelo schema de saída da receita.
 */
export async function runRecipe(
  options: GeneratorClientOptions,
  request: RunRecipeRequest,
): Promise<GeneratorResult<RunRecipeResponse>> {
  return post(options, {
    path: RUN_RECIPE_PATH,
    body: RunRecipeRequestSchema.parse(request),
    defaultTimeoutMs: GENERATOR_RUN_TIMEOUT_MS,
    success: RunRecipeResponseSchema,
    onError: (status, payload) => {
      const missing = MissingSectionsErrorSchema.safeParse(payload);
      if (!missing.success) return commonError(status, payload);
      const { missingSections } = missing.data.error;
      return {
        ok: false,
        error: {
          kind: 'missing_sections',
          message: `o perfil não tem as seções exigidas pela receita (${status}): ${missingSections.join(', ')}`,
          missingSections,
        },
      };
    },
  });
}
