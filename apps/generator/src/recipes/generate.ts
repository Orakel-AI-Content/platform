// Chamada registrada ao LLM com saída estruturada, a mesma para a rota de executar receita e para
// as etapas pagas de uma produção (platform#1067). Abre a execução (executions.ts) antes de
// chamar o LLM e não chama se não abrir; fecha em todo caminho: sucesso, falha conhecida (com o
// motivo e o uso que o provedor informou) e erro desconhecido. Falha ao fechar só vai para o
// log: a saída já paga ainda é devolvida, e a linha fica `running` para a recuperação.
// Custo pela tabela de preços, com o id configurado do modelo; no OpenRouter, vale antes o custo
// que o provedor informa na resposta, e a tabela fica de reserva (platform#1271). A linha guarda o
// modelo que respondeu. Uma tentativa só (maxRetries: 0); a mensagem do provedor e a saída inválida
// do modelo nunca são repassadas, logadas nem gravadas.
//
// Leitura externa (platform#1090): a chamada com `search` leva as ferramentas da busca
// (llm/search.ts) e nenhuma outra; conjunto com ferramenta além de buscar e ler, ou sem a de
// buscar, é recusado antes de abrir a execução. O custo de tabela é o dos tokens mais o das buscas
// cobradas; o informado pelo provedor já inclui as buscas, e nada é somado a ele. A chamada devolve
// também as páginas que as ferramentas de fato buscaram ou leram (platform#1171), nunca as que o
// modelo cita no texto.
import type { ErrorCode, RecipeRef } from '@orakel/generator-contract';
import { APICallError, generateText, NoObjectGeneratedError, Output, stepCountIs } from 'ai';
import type { Logger } from 'pino';
import type { z } from 'zod';
import type { ExecutionEnd, ExecutionLog, FailureReason, OpenExecution } from '../executions.ts';
import { ProviderKeyMissingError, type ResolvedModel } from '../llm/model.ts';
import {
  assertReadOnlyTools,
  ToolNotAllowedError,
  type ConsultedPage,
  type WebSearch,
} from '../llm/search.ts';
import { costUsd, costWithSearchesUsd, type TokenUsage } from '../pricing.ts';
import type { RecipePrompt } from './prompt.ts';

/** Teto de saída da geração; por receita só quando uma receita precisar. */
export const RUN_MAX_OUTPUT_TOKENS = 4000;

/**
 * Passos de uma leitura externa. Na Anthropic as ferramentas rodam no provedor, num passo só; o
 * teto vale para as executadas aqui (a busca `fixture`), uma por passo, e a resposta final.
 */
export const READ_MAX_STEPS = 16;

export type Generated<Output> = {
  ok: true;
  output: Output;
  modelId: string;
  usage: TokenUsage;
  /** Custo em dólares que o provedor informou na resposta; `null` quando não informou. */
  reportedCostUsd: number | null;
  /** Buscas cobradas; zero sem leitura externa. */
  searches: number;
  /** Páginas consultadas pelas ferramentas, sem repetição; vazia sem leitura externa. */
  pages: ConsultedPage[];
};

/** Falha conhecida da chamada: o erro do contrato, o motivo gravado e o uso informado. */
type GenerateFailure = {
  ok: false;
  code: ErrorCode;
  message: string;
  reason: FailureReason;
  usage: TokenUsage | null;
  /** O custo da falha não pode ser conhecido (buscas da leitura externa sem contagem). */
  costUnknown?: true;
};

export type GenerateCall<Output> = RecipePrompt & {
  schema: z.ZodType<Output>;
  name: string;
  ref: RecipeRef;
  /** Leitura externa: as ferramentas de buscar e ler da busca, e nenhuma outra. */
  search?: WebSearch;
};

/** Uso informado pelo AI SDK; sem ele, desconhecido (null), nunca zero. */
function toUsage(
  usage: { inputTokens: number | undefined; outputTokens: number | undefined } | undefined,
): TokenUsage | null {
  if (usage === undefined) return null;
  return { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 };
}

/** Uma chamada ao LLM com saída estruturada; as falhas conhecidas viram erro do contrato. */
async function generate<Output>(
  model: ResolvedModel,
  { system, prompt, schema, name, ref, search }: GenerateCall<Output>,
  timeoutMs: number,
  logger: Logger | undefined,
): Promise<Generated<Output> | GenerateFailure> {
  const signal = AbortSignal.timeout(timeoutMs);
  let result;
  try {
    result = await generateText({
      model: model.languageModel,
      system,
      prompt,
      // O nome leva o id da receita e o modo: guia o provedor e diz ao fixture o que devolver.
      output: Output.object({ schema, name }),
      maxRetries: 0,
      maxOutputTokens: RUN_MAX_OUTPUT_TOKENS,
      abortSignal: signal,
      ...(search === undefined
        ? {}
        : {
            tools: search.tools,
            stopWhen: stepCountIs(READ_MAX_STEPS),
            // O teto da busca da OpenAI vai na chamada; o modelo soma as suas (model.ts).
            ...(search.providerOptions === undefined
              ? {}
              : { providerOptions: search.providerOptions }),
            // A busca do OpenRouter conta as buscas cobradas pelo corpo da resposta de cada passo.
            ...(search.readsResponseBody === true ? { include: { responseBody: true } } : {}),
          }),
    });
  } catch (error) {
    if (signal.aborted) {
      logger?.warn({ model: model.id, recipe: ref, timeoutMs }, 'provedor sem resposta no prazo');
      return {
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor não respondeu em ${String(timeoutMs / 1000)} s`,
        reason: 'provider_timeout',
        usage: null,
      };
    }
    if (APICallError.isInstance(error)) {
      logger?.warn(
        { model: model.id, recipe: ref, statusCode: error.statusCode },
        'provedor recusou a chamada',
      );
      const status = error.statusCode === undefined ? 'sem status' : String(error.statusCode);
      return {
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor recusou a chamada (${status})`,
        reason: 'provider_error',
        usage: null,
      };
    }
    if (NoObjectGeneratedError.isInstance(error)) {
      logger?.warn({ model: model.id, recipe: ref }, 'modelo devolveu saída fora do formato');
      return {
        ok: false,
        code: 'provider_unavailable',
        message: 'O modelo devolveu uma saída fora do formato da receita',
        reason: 'invalid_output',
        // O modelo respondeu: os tokens foram cobrados mesmo com a saída inválida. As buscas da
        // leitura externa também, mas o erro não as informa: custo desconhecido, não subestimado.
        usage: toUsage(error.usage),
        ...(search === undefined ? {} : { costUnknown: true as const }),
      };
    }
    throw error;
  }

  return {
    ok: true,
    output: result.output,
    modelId:
      model.provider === 'fixture' ? 'fixture' : `${model.provider}:${result.response.modelId}`,
    // Total de todos os passos: igual ao do único passo sem leitura externa.
    usage: toUsage(result.totalUsage) ?? { inputTokens: 0, outputTokens: 0 },
    reportedCostUsd: model.reportedCostUsd?.(result.steps) ?? null,
    searches: search === undefined ? 0 : search.billableSearches(result.steps),
    pages: search === undefined ? [] : search.pages(result.steps),
  };
}

export type Logged = {
  log: ExecutionLog;
  now: () => Date;
  timeoutMs: number;
  logger: Logger | undefined;
};

/** Falha da chamada registrada, já como erro do contrato. */
export type GenerateLoggedFailure = { ok: false; code: ErrorCode; message: string };

/**
 * Abre a execução, chama o LLM e fecha a execução com o desfecho. Sem registro aberto não há
 * chamada: a falha ao abrir vira internal.
 *
 * Com o provedor do modelo em vigor sem chave (`ProviderKeyMissingError`, do `modelOrMissingKey`),
 * a execução é aberta com o modelo configurado e fechada como falha, sem uso nem custo, e o
 * provedor não é chamado. O erro nomeia o provedor.
 */
export async function generateLogged<Output>(
  { log, now, timeoutMs, logger }: Logged,
  model: ResolvedModel | ProviderKeyMissingError,
  opening: Omit<OpenExecution, 'prompt' | 'model' | 'startedAt'>,
  call: GenerateCall<Output>,
): Promise<{ ok: true; runId: string; generated: Generated<Output> } | GenerateLoggedFailure> {
  if (call.search !== undefined) {
    try {
      assertReadOnlyTools(call.search.tools);
    } catch (error) {
      if (!(error instanceof ToolNotAllowedError)) throw error;
      logger?.error({ recipe: call.ref, tools: Object.keys(call.search.tools) }, error.message);
      return { ok: false, code: 'internal', message: 'A leitura externa só pode buscar e ler' };
    }
  }

  let runId: string;
  try {
    runId = await log.open({
      ...opening,
      prompt: { system: call.system, prompt: call.prompt },
      model: model instanceof ProviderKeyMissingError ? model.modelId : model.id,
      startedAt: now(),
    });
  } catch (error) {
    logger?.error({ err: error, recipe: call.ref }, 'falha ao abrir o registro da execução');
    return { ok: false, code: 'internal', message: 'Não foi possível registrar a execução' };
  }

  const close = async (execution: ExecutionEnd): Promise<void> => {
    try {
      await log.close(runId, { ...execution, finishedAt: now() });
    } catch (error) {
      logger?.error({ err: error, runId }, 'falha ao fechar o registro da execução');
    }
  };
  if (model instanceof ProviderKeyMissingError) {
    logger?.error(
      { provider: model.provider, model: model.modelId, recipe: call.ref },
      'provedor em vigor sem chave no motor',
    );
    await close({
      outcome: 'failed',
      reason: 'provider_key_missing',
      model: model.modelId,
      usage: null,
      costUsd: null,
    });
    return { ok: false, code: 'provider_unavailable', message: model.message };
  }
  const { search } = call;
  const cost = (usage: TokenUsage | null, searches = 0) => {
    if (usage === null) return null;
    return search === undefined
      ? costUsd(model.id, usage)
      : costWithSearchesUsd(model.id, usage, { provider: search.provider, count: searches });
  };

  let generated;
  try {
    generated = await generate(model, call, timeoutMs, logger);
  } catch (error) {
    await close({
      outcome: 'failed',
      reason: 'internal',
      model: model.id,
      usage: null,
      costUsd: null,
    });
    throw error;
  }
  if (!generated.ok) {
    await close({
      outcome: 'failed',
      reason: generated.reason,
      model: model.id,
      usage: generated.usage,
      costUsd: generated.costUnknown === true ? null : cost(generated.usage),
    });
    return { ok: false, code: generated.code, message: generated.message };
  }
  await close({
    outcome: 'succeeded',
    model: generated.modelId,
    usage: generated.usage,
    // O informado já inclui as buscas; a tabela só vale quando o provedor não informa.
    costUsd: generated.reportedCostUsd ?? cost(generated.usage, generated.searches),
  });
  return { ok: true, runId, generated };
}
