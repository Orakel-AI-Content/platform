import { createAnthropic } from '@ai-sdk/anthropic';
import { EXAMPLE_RECIPE_ID, ExampleRecipeOutputSchema } from '@orakel/generator-contract';
import { tool, type ToolSet } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DEFAULT_LLM_MODEL } from '../env.ts';
import { FIXTURE_RECIPE_OUTPUTS, FIXTURE_USAGE } from '../llm/fixture.ts';
import { ProviderKeyMissingError, resolveModel, type ResolvedModel } from '../llm/model.ts';
import {
  anthropicSearch,
  FIXTURE_PAGE,
  fixtureSearch,
  openaiSearch,
  openrouterSearch,
  type WebSearch,
} from '../llm/search.ts';
import { costUsd, WEB_SEARCH_PRICE_USD } from '../pricing.ts';
import { memoryExecutionLog } from '../testing/memory-executions.ts';
import { generateLogged, type GenerateCall } from './generate.ts';

const OUTPUT = { text: 'Um site de receitas veganas para quem trabalha fora.' };
const USAGE = { input_tokens: 1_200, output_tokens: 80 };

/**
 * Resposta da Messages API com a saída em JSON e o uso, inclusive o de ferramentas de servidor;
 * `blocks` vêm antes da saída (ex.: buscas e leituras executadas no provedor).
 */
function messagesResponse(
  serverToolUse?: Record<string, number>,
  blocks: readonly unknown[] = [],
  output: unknown = OUTPUT,
): Response {
  return Response.json({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5-20261001',
    content: [...blocks, { type: 'text', text: JSON.stringify(output) }],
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

/** Busca executada no provedor, com os resultados dados. */
function searchBlocks(id: string, results: readonly { url: string; title: string }[]) {
  return [
    { type: 'server_tool_use', id, name: 'web_search', input: { query: 'roseiras' } },
    {
      type: 'web_search_tool_result',
      tool_use_id: id,
      content: results.map((r) => ({
        type: 'web_search_result',
        ...r,
        encrypted_content: 'cifrado',
        page_age: null,
      })),
    },
  ];
}

/** Leitura executada no provedor: a página com título, ou a falha da leitura. */
function fetchBlocks(id: string, url: string, title: string | null) {
  return [
    { type: 'server_tool_use', id, name: 'web_fetch', input: { url } },
    {
      type: 'web_fetch_tool_result',
      tool_use_id: id,
      content:
        title === null
          ? { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' }
          : {
              type: 'web_fetch_result',
              url,
              retrieved_at: '2026-12-05T10:00:00Z',
              content: {
                type: 'document',
                source: { type: 'text', media_type: 'text/plain', data: 'Texto da página.' },
                title,
                citations: { enabled: false },
              },
            },
    },
  ];
}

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

  it('devolve as páginas que as ferramentas buscaram e leram, uma vez cada', async () => {
    const { model } = anthropicWithFakeFetch(() =>
      messagesResponse({ web_search_requests: 2 }, [
        ...searchBlocks('srv_1', [
          { url: 'https://a.example/poda', title: 'Poda de roseiras' },
          { url: 'https://b.example/inverno', title: 'Jardim no inverno' },
        ]),
        ...fetchBlocks('srv_2', 'https://a.example/poda', 'Poda de roseiras: guia'),
        ...searchBlocks('srv_3', [
          { url: 'https://b.example/inverno', title: 'Jardim no inverno' },
        ]),
      ]),
    );
    const { deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(anthropicSearch()));

    expect(result).toMatchObject({
      ok: true,
      generated: {
        output: OUTPUT,
        pages: [
          { url: 'https://a.example/poda', title: 'Poda de roseiras' },
          { url: 'https://b.example/inverno', title: 'Jardim no inverno' },
        ],
      },
    });
  });

  it('endereço só citado pelo modelo, ou de leitura que falhou, não entra nas páginas', async () => {
    const cited = { text: 'Segundo https://inventado.example/fonte, pode-se podar em julho.' };
    const { model } = anthropicWithFakeFetch(() =>
      messagesResponse(
        { web_search_requests: 1 },
        [
          ...searchBlocks('srv_1', [{ url: 'https://a.example/poda', title: 'Poda de roseiras' }]),
          ...fetchBlocks('srv_2', 'https://c.example/fora', null),
        ],
        cited,
      ),
    );
    const { deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(anthropicSearch()));

    expect(result).toMatchObject({
      ok: true,
      generated: {
        output: cited,
        pages: [{ url: 'https://a.example/poda', title: 'Poda de roseiras' }],
      },
    });
  });

  it('sem leitura externa, não há página consultada', async () => {
    const { model } = anthropicWithFakeFetch(() => messagesResponse());
    const { deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call());

    expect(result).toMatchObject({ ok: true, generated: { pages: [] } });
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

  it('recusa o conjunto sem a busca sem abrir execução nem chamar o provedor', async () => {
    const { model, fetch } = anthropicWithFakeFetch(() => messagesResponse());
    const { log, deps } = logged();
    const search = anthropicSearch();
    const { web_fetch: read } = search.tools;

    const withoutSearch: ToolSet[] = [{ web_fetch: read! }, {}];

    for (const tools of withoutSearch) {
      const result = await generateLogged(deps, model, OPENING, call({ ...search, tools }));

      expect(result).toEqual({
        ok: false,
        code: 'internal',
        message: 'A leitura externa só pode buscar e ler',
      });
    }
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
      generated: {
        output: FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID],
        searches: 0,
        pages: [{ url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title }],
      },
    });
    expect(log.rows[0]?.close).toMatchObject({ usage: FIXTURE_USAGE, costUsd: 0 });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});

describe('generateLogged com leitura externa pela OpenAI', () => {
  const MODEL_ID = 'openai:gpt-6.2-sol';

  /** Resposta da API Responses: as chamadas do `web_search` dadas, e depois a saída em JSON. */
  function responsesResponse(calls: readonly unknown[], output: unknown = OUTPUT): Response {
    return Response.json({
      id: 'resp_1',
      object: 'response',
      created_at: 1_796_000_000,
      status: 'completed',
      model: 'gpt-6.2-sol',
      output: [
        ...calls,
        {
          type: 'message',
          id: 'msg_1',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify(output), annotations: [] }],
        },
      ],
      usage: { ...USAGE, total_tokens: USAGE.input_tokens + USAGE.output_tokens },
    });
  }

  const searchCall = (id: string, urls: readonly string[]) => ({
    type: 'web_search_call',
    id,
    status: 'completed',
    action: {
      type: 'search',
      queries: ['roseiras'],
      sources: urls.map((url) => ({ type: 'url', url })),
    },
  });
  const openPageCall = (id: string, url: string) => ({
    type: 'web_search_call',
    id,
    status: 'completed',
    action: { type: 'open_page', url },
  });

  /** O modelo da OpenAI de verdade (`resolveModel`), com o `fetch` global simulado. */
  function openaiWithFakeFetch(response: () => Response) {
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', (_url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      requests.push(JSON.parse(body) as Record<string, unknown>);
      return Promise.resolve(response());
    });
    return { model: resolveModel(MODEL_ID, { openai: 'chave' }), requests };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('manda só a busca da OpenAI, com o teto de 15 chamadas e o pedido das fontes', async () => {
    const { model, requests } = openaiWithFakeFetch(() => responsesResponse([]));
    const { deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(openaiSearch()));

    expect(result.ok).toBe(true);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(toolsOf(request).map(({ type }) => type)).toEqual(['web_search']);
    expect(request['max_tool_calls']).toBe(15);
    expect(request['include']).toContain('web_search_call.action.sources');
    // As opções do modelo (model.ts) seguem valendo ao lado das da busca.
    expect(request['text']).toMatchObject({ format: { type: 'json_schema', strict: false } });
  });

  it('sem leitura externa, o pedido não leva ferramenta nem teto', async () => {
    const { model, requests } = openaiWithFakeFetch(() => responsesResponse([]));
    const { deps } = logged();

    await generateLogged(deps, model, OPENING, call());

    expect(toolsOf(requests[0]!)).toEqual([]);
    expect(requests[0]).not.toHaveProperty('max_tool_calls');
  });

  it('soma ao custo dos tokens o das buscas e devolve as fontes consultadas, não as citadas', async () => {
    const cited = { text: 'Segundo https://inventado.example/fonte, pode-se podar em julho.' };
    const { model } = openaiWithFakeFetch(() =>
      responsesResponse(
        [
          searchCall('ws_1', ['https://a.example/poda', 'https://b.example/inverno']),
          openPageCall('ws_2', 'https://a.example/poda'),
          searchCall('ws_3', ['https://b.example/inverno']),
        ],
        cited,
      ),
    );
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(openaiSearch()));

    expect(result).toMatchObject({
      ok: true,
      generated: {
        output: cited,
        searches: 2,
        pages: [
          { url: 'https://a.example/poda', title: 'https://a.example/poda' },
          { url: 'https://b.example/inverno', title: 'https://b.example/inverno' },
        ],
      },
    });
    const usage = { inputTokens: USAGE.input_tokens, outputTokens: USAGE.output_tokens };
    const tokens = costUsd(MODEL_ID, usage);
    expect(tokens).not.toBeNull();
    expect(log.rows[0]?.close?.costUsd).toBeCloseTo(tokens! + 2 * WEB_SEARCH_PRICE_USD.openai, 12);
  });
});

describe('generateLogged com leitura externa pelo OpenRouter', () => {
  const MODEL_ID = 'openrouter:anthropic/claude-haiku-5.5';

  /** Resposta do `/chat/completions`: a saída em JSON, as anotações e as buscas no `usage`. */
  function chatResponse(
    searches: number | undefined,
    citations: readonly { url: string; title?: string }[] = [],
    output: unknown = OUTPUT,
  ): Response {
    return Response.json({
      id: 'gen-1',
      object: 'chat.completion',
      created: 1,
      model: 'anthropic/claude-haiku-5.5',
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify(output),
            annotations: citations.map((url_citation) => ({ type: 'url_citation', url_citation })),
          },
        },
      ],
      usage: {
        prompt_tokens: USAGE.input_tokens,
        completion_tokens: USAGE.output_tokens,
        total_tokens: USAGE.input_tokens + USAGE.output_tokens,
        ...(searches === undefined
          ? {}
          : { server_tool_use_details: { web_search_requests: searches } }),
      },
    });
  }

  /** O modelo do OpenRouter de verdade (`resolveModel`), com o `fetch` global simulado. */
  function openrouterWithFakeFetch(response: () => Response) {
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', (_url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      requests.push(JSON.parse(body) as Record<string, unknown>);
      return Promise.resolve(response());
    });
    return { model: resolveModel(MODEL_ID, { openrouter: 'chave' }), requests };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('manda só a busca do OpenRouter, com o motor exa, 5 resultados e o teto de 5 buscas', async () => {
    const { model, requests } = openrouterWithFakeFetch(() => chatResponse(0));
    const { deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(openrouterSearch()));

    expect(result.ok).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.['tools']).toEqual([
      { type: 'openrouter:web_search', engine: 'exa', max_results: 5, max_uses: 5 },
    ]);
  });

  it('sem leitura externa, o pedido não leva ferramenta', async () => {
    const { model, requests } = openrouterWithFakeFetch(() => chatResponse(undefined));
    const { deps } = logged();

    await generateLogged(deps, model, OPENING, call());

    expect(requests[0]?.['tools'] ?? []).toEqual([]);
  });

  it('soma ao custo dos tokens o das buscas informadas e devolve as fontes das anotações, não as do texto', async () => {
    const cited = { text: 'Segundo https://inventado.example/fonte, pode-se podar em julho.' };
    const { model } = openrouterWithFakeFetch(() =>
      chatResponse(
        2,
        [
          { url: 'https://a.example/poda', title: 'Poda' },
          { url: 'https://b.example/inverno' },
          { url: 'https://a.example/poda', title: 'Poda, de novo' },
        ],
        cited,
      ),
    );
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(openrouterSearch()));

    expect(result).toMatchObject({
      ok: true,
      generated: {
        output: cited,
        searches: 2,
        pages: [
          { url: 'https://a.example/poda', title: 'Poda' },
          { url: 'https://b.example/inverno', title: 'https://b.example/inverno' },
        ],
      },
    });
    const usage = { inputTokens: USAGE.input_tokens, outputTokens: USAGE.output_tokens };
    const tokens = costUsd(MODEL_ID, usage);
    expect(tokens).not.toBeNull();
    expect(log.rows[0]?.close?.costUsd).toBeCloseTo(
      tokens! + 2 * WEB_SEARCH_PRICE_USD.openrouter,
      12,
    );
  });

  it('sem a contagem na resposta, nenhuma busca é somada ao custo', async () => {
    const { model } = openrouterWithFakeFetch(() => chatResponse(undefined));
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(openrouterSearch()));

    expect(result).toMatchObject({ ok: true, generated: { searches: 0, pages: [] } });
    const usage = { inputTokens: USAGE.input_tokens, outputTokens: USAGE.output_tokens };
    expect(log.rows[0]?.close?.costUsd).toBe(costUsd(MODEL_ID, usage));
  });
});

describe('generateLogged com o custo informado pelo OpenRouter', () => {
  const MODEL_ID = 'openrouter:anthropic/claude-haiku-5.5';
  const TOKENS = { inputTokens: USAGE.input_tokens, outputTokens: USAGE.output_tokens };
  /** Diferente de qualquer preço de tabela para o uso de teste. */
  const REPORTED = 0.123456;

  type Reply = {
    /** `usage.cost` da resposta; ausente quando o provedor não informa. */
    cost?: number;
    searches?: number;
    /** Chamada de ferramenta no lugar da saída: a resposta de um passo intermediário. */
    toolCall?: true;
  };

  /** Resposta do `/chat/completions` com o custo no `usage`, como o OpenRouter o informa. */
  function chatResponse({ cost, searches, toolCall }: Reply): Response {
    return Response.json({
      id: 'gen-1',
      object: 'chat.completion',
      created: 1,
      model: 'anthropic/claude-haiku-5.5',
      choices: [
        toolCall === true
          ? {
              index: 0,
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'web_search', arguments: '{"query":"roseiras"}' },
                  },
                ],
              },
            }
          : {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(OUTPUT) },
            },
      ],
      usage: {
        prompt_tokens: USAGE.input_tokens,
        completion_tokens: USAGE.output_tokens,
        total_tokens: USAGE.input_tokens + USAGE.output_tokens,
        ...(cost === undefined ? {} : { cost }),
        ...(searches === undefined
          ? {}
          : { server_tool_use_details: { web_search_requests: searches } }),
      },
    });
  }

  /** O modelo do OpenRouter de verdade (`resolveModel`); cada chamada consome uma resposta. */
  function openrouterWithFakeFetch(replies: readonly Reply[], id: string = MODEL_ID) {
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', (_url: string | URL | Request, init?: RequestInit) => {
      const reply = replies[requests.length];
      const body = typeof init?.body === 'string' ? init.body : '';
      requests.push(JSON.parse(body) as Record<string, unknown>);
      return Promise.resolve(
        reply === undefined ? new Response(null, { status: 500 }) : chatResponse(reply),
      );
    });
    return { model: resolveModel(id, { openrouter: 'chave' }), requests };
  }

  /** Ferramentas executadas aqui, uma por passo: a chamada do OpenRouter com mais de um passo. */
  const localSearch = (): WebSearch => ({ ...fixtureSearch(), provider: 'openrouter' });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('grava o custo informado, mesmo com outro preço na tabela', async () => {
    const { model, requests } = openrouterWithFakeFetch([{ cost: REPORTED }]);
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call());

    expect(result).toMatchObject({ ok: true, generated: { reportedCostUsd: REPORTED } });
    expect(requests[0]?.['usage']).toEqual({ include: true });
    expect(costUsd(MODEL_ID, TOKENS)).not.toBe(REPORTED);
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'succeeded',
      usage: TOKENS,
      costUsd: REPORTED,
    });
  });

  it('sem custo na resposta, grava o de tabela', async () => {
    const { model } = openrouterWithFakeFetch([{}]);
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call());

    expect(result).toMatchObject({ ok: true, generated: { reportedCostUsd: null } });
    const table = costUsd(MODEL_ID, TOKENS);
    expect(table).not.toBeNull();
    expect(log.rows[0]?.close?.costUsd).toBe(table);
  });

  it('sem custo na resposta e com o modelo fora da tabela, grava nulo', async () => {
    const { model } = openrouterWithFakeFetch([{}], 'openrouter:fornecedor/fora-da-tabela');
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call());

    expect(result.ok).toBe(true);
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', costUsd: null });
  });

  it('com o modelo fora da tabela, o custo informado é gravado', async () => {
    const { model } = openrouterWithFakeFetch(
      [{ cost: REPORTED }],
      'openrouter:fornecedor/fora-da-tabela',
    );
    const { log, deps } = logged();

    await generateLogged(deps, model, OPENING, call());

    expect(log.rows[0]?.close?.costUsd).toBe(REPORTED);
  });

  it('com buscas, grava só o informado, sem somar o preço de tabela da busca', async () => {
    const { model } = openrouterWithFakeFetch([{ cost: REPORTED, searches: 2 }]);
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(openrouterSearch()));

    expect(result).toMatchObject({ ok: true, generated: { searches: 2 } });
    expect(log.rows[0]?.close?.costUsd).toBe(REPORTED);
  });

  it('custo informado igual a zero grava zero, não o preço de tabela', async () => {
    const { model } = openrouterWithFakeFetch([{ cost: 0 }]);
    const { log, deps } = logged();

    await generateLogged(deps, model, OPENING, call());

    expect(costUsd(MODEL_ID, TOKENS)).toBeGreaterThan(0);
    expect(log.rows[0]?.close?.costUsd).toBe(0);
  });

  it('em vários passos com custo em todos, grava a soma', async () => {
    const { model, requests } = openrouterWithFakeFetch([
      { cost: 0.01, toolCall: true },
      { cost: 0.0025 },
    ]);
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(localSearch()));

    expect(result.ok).toBe(true);
    expect(requests).toHaveLength(2);
    expect(log.rows[0]?.close?.costUsd).toBeCloseTo(0.0125, 12);
  });

  it('em vários passos com um sem custo, grava o de tabela da chamada inteira', async () => {
    const { model, requests } = openrouterWithFakeFetch([{ cost: 0.01, toolCall: true }, {}]);
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call(localSearch()));

    expect(result).toMatchObject({ ok: true, generated: { reportedCostUsd: null } });
    expect(requests).toHaveLength(2);
    const total = { inputTokens: 2 * TOKENS.inputTokens, outputTokens: 2 * TOKENS.outputTokens };
    expect(log.rows[0]?.close).toMatchObject({ usage: total, costUsd: costUsd(MODEL_ID, total) });
  });

  it('a recusa do provedor fecha sem custo', async () => {
    const { model } = openrouterWithFakeFetch([]);
    const { log, deps } = logged();

    const result = await generateLogged(deps, model, OPENING, call());

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'failed',
      reason: 'provider_error',
      usage: null,
      costUsd: null,
    });
  });
});

describe('generateLogged com o provedor em vigor sem chave', () => {
  it.each(['anthropic', 'openai', 'openrouter'] as const)(
    '%s: registra a execução como falha, sem custo, e não chama provedor nenhum',
    async (provider) => {
      const fetch = vi.spyOn(globalThis, 'fetch');
      const { log, deps } = logged();
      const modelId = `${provider}:modelo-x`;

      const result = await generateLogged(
        deps,
        new ProviderKeyMissingError(provider, modelId),
        OPENING,
        call(),
      );

      expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
      expect(result.ok ? '' : result.message).toContain(provider);
      expect(log.rows).toHaveLength(1);
      expect(log.rows[0]?.open).toMatchObject({ model: modelId, recipe: OPENING.recipe });
      expect(log.rows[0]?.close).toEqual({
        outcome: 'failed',
        reason: 'provider_key_missing',
        model: modelId,
        usage: null,
        costUsd: null,
        finishedAt: expect.any(Date) as Date,
      });
      expect(fetch).not.toHaveBeenCalled();
      fetch.mockRestore();
    },
  );

  it('sem registro aberto, responde internal e não fecha nada', async () => {
    const { deps } = logged();
    const close = vi.fn<typeof deps.log.close>();
    const log = { open: () => Promise.reject(new Error('banco fora')), close };

    const result = await generateLogged(
      { ...deps, log },
      new ProviderKeyMissingError('openai', 'openai:modelo-x'),
      OPENING,
      call(),
    );

    expect(result).toMatchObject({ ok: false, code: 'internal' });
    expect(close).not.toHaveBeenCalled();
  });
});
