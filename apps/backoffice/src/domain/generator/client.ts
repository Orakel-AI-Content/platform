import {
  ErrorResponseSchema,
  TestCallRequestSchema,
  TestCallResponseSchema,
  type TestCallResponse,
} from '@orakel/generator-contract';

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
 * - `generator`: o motor respondeu com um erro do contrato (provedor fora do ar, interno…).
 */
export type GeneratorFailureKind = 'unreachable' | 'unauthorized' | 'contract' | 'generator';

export type GeneratorFailure = { kind: GeneratorFailureKind; message: string };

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

/** Pede ao motor a chamada de teste ao LLM e devolve texto, modelo e uso já validados. */
export async function testCall(
  options: GeneratorClientOptions,
  prompt: string,
): Promise<GeneratorResult<TestCallResponse>> {
  const { baseUrl, token, timeoutMs = GENERATOR_TIMEOUT_MS, fetch: doFetch = fetch } = options;
  const body = TestCallRequestSchema.parse({ prompt });
  const url = new URL(TEST_CALL_PATH, baseUrl);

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
    const parsed = TestCallResponseSchema.safeParse(payload);
    if (parsed.success) return { ok: true, value: parsed.data };
    return fail('contract', `o motor respondeu fora do contrato (${status})`);
  }

  const parsed = ErrorResponseSchema.safeParse(payload);
  if (response.status === 401 || (parsed.success && parsed.data.error.code === 'unauthorized')) {
    return fail('unauthorized', `o motor recusou a credencial do Backoffice (${status})`);
  }
  if (!parsed.success) {
    return fail('contract', `o motor respondeu com erro fora do contrato (${status})`);
  }
  const { code, message } = parsed.data.error;
  return fail('generator', `o motor respondeu com erro ${code} (${status}): ${message}`);
}
