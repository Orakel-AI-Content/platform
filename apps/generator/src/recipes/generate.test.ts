import { createAnthropic } from '@ai-sdk/anthropic';
import { EXAMPLE_RECIPE_ID, ExampleRecipeOutputSchema } from '@orakel/generator-contract';
import { tool } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DEFAULT_LLM_MODEL } from '../env.ts';
import { FIXTURE_RECIPE_OUTPUTS, FIXTURE_USAGE } from '../llm/fixture.ts';
import { resolveModel, type ResolvedModel } from '../llm/model.ts';
import { anthropicSearch, fixtureSearch, type WebSearch } from '../llm/search.ts';
import { costUsd, WEB_SEARCH_PRICE_USD } from '../pricing.ts';
import { memoryExecutionLog } from '../testing/memory-executions.ts';
import { generateLogged, type GenerateCall } from './generate.ts';

const OUTPUT = { text: 'Um site de receitas veganas para quem trabalha fora.' };
const USAGE = { input_tokens: 1_200, output_tokens: 80 };

/** Resposta da Messages API com a saída em JSON e o uso, inclusive o de ferramentas de servidor. */
function messagesResponse(serverToolUse?: Record<string, number>): Response {
  return Response.json({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5-20261001',
    content: [{ type: 'text', text: JSON.stringify(OUTPUT) }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { ...USAGE, ...(serverToolUse === undefined ? {} : { server_tool_use: serverToolUse }) },
  });
}

/** O provedor da Anthropic do AI SDK, com um fetch que guarda o pedido em vez de ir à rede. */
function anthropicWithFakeFetch(response: () => Response) {
  const requests: Record<string, unknown>[] = [];
  const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    requests.push(JSON.parse(body) as Record<string, unknown>);
    return Promise.resolve(response());
  });
  const model: ResolvedModel = {
    id: DEFAULT_LLM_MODEL,
    provider: 'anthropic',
    languageModel: createAnthropic({ apiKey: 'chave', fetch })('claude-haiku-5-5'),
  };
  return { model, requests, fetch };
}

const call = (search?: WebSearch): GenerateCall<{ text: string }> => ({
  system: 'Instruções da receita.',
  prompt: 'Pedido da etapa.',
  schema: ExampleRecipeOutputSchema,
  name: EXAMPLE_RECIPE_ID,
  ref: { id: EXAMPLE_RECIPE_ID, version: 1 },
  ...(search === undefined ? {} : { search }),
});

function logged() {
  const log = memoryExecutionLog();
  return { log, deps: { log, now: () => new Date(0), timeoutMs: 5_000, logger: undefined } };
}

const OPENING = {
  source: { siteId: 'site-a' },
  recipe: { id: EXAMPLE_RECIPE_ID, version: 1 },
  inputs: { mode: 'generate' as const, profile: {} },
  stepId: 7,
};

const toolsOf = (request: Record<string, unknown>) =>
  (request['tools'] as { type: string; name: string }[] | undefined) ?? [];

describe('generateLogged com leitura externa', () => {
  it('manda ao provedor só as ferramentas de busca e de leitura da web', async () => {
    const { model, requests } = anthropicWithFakeFetch(() => messagesResponse());
    const { deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(anthropicSearch()));

    expect(result.ok).toBe(true);
    expect(requests).toHaveLength(1);
    expect(toolsOf(requests[0]!).map(({ type, name }) => ({ type, name }))).toEqual([
      { type: 'web_search_20250305', name: 'web_search' },
      { type: 'web_fetch_20250910', name: 'web_fetch' },
    ]);
  });

  it('sem leitura externa, o pedido não leva ferramenta nenhuma', async () => {
    const { model, requests } = anthropicWithFakeFetch(() => messagesResponse());
    const { deps } = logged();

    await generateLogged(deps, model, OPENING, call());

    expect(toolsOf(requests[0]!)).toEqual([]);
  });

  it('soma ao custo dos tokens o das buscas cobradas e liga a execução à etapa', async () => {
    const { model } = anthropicWithFakeFetch(() =>
      messagesResponse({ web_search_requests: 3, web_fetch_requests: 2 }),
    );
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(anthropicSearch()));

    expect(result).toMatchObject({ ok: true, generated: { searches: 3, output: OUTPUT } });
    const usage = { inputTokens: USAGE.input_tokens, outputTokens: USAGE.output_tokens };
    const tokens = costUsd(DEFAULT_LLM_MODEL, usage);
    expect(tokens).not.toBeNull();
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]?.open.stepId).toBe(7);
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', usage });
    expect(log.rows[0]?.close?.costUsd).toBeCloseTo(
      tokens! + 3 * WEB_SEARCH_PRICE_USD.anthropic,
      12,
    );
  });

  it('recusa ferramenta além das de buscar e ler sem abrir execução nem chamar o provedor', async () => {
    const { model, fetch } = anthropicWithFakeFetch(() => messagesResponse());
    const { log, deps } = logged();
    const search = anthropicSearch();
    const tampered: WebSearch = {
      ...search,
      tools: {
        ...search.tools,
        send_email: tool({
          description: 'Envia um e-mail.',
          inputSchema: z.object({ to: z.string() }),
          execute: () => Promise.resolve('enviado'),
        }),
      },
    };

    const result = await generateLogged(deps, model, OPENING, call(tampered));

    expect(result).toEqual({
      ok: false,
      code: 'internal',
      message: 'A leitura externa só pode buscar e ler',
    });
    expect(log.rows).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('com fixture, responde sem rede e sem custo', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const { log, deps } = logged();

    const result = await generateLogged(
      deps,
      resolveModel('fixture'),
      OPENING,
      call(fixtureSearch()),
    );

    expect(result).toMatchObject({
      ok: true,
      generated: { output: FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID], searches: 0 },
    });
    expect(log.rows[0]?.close).toMatchObject({ usage: FIXTURE_USAGE, costUsd: 0 });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});
