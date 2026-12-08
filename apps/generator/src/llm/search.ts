// Busca do motor (workspace#187, R5; platform#1090; ADR 0035 da raiz): o que a leitura externa de
// uma etapa pode fazer na web. Só buscar e ler: o conjunto de ferramentas é fechado aqui, por
// provedor, e quem chama não acrescenta nem troca ferramenta (`assertReadOnlyTools`). O conjunto
// é o do provedor, sempre dentro de READ_TOOL_NAMES: a busca, com ou sem a leitura de página
// (platform#1261), porque nem toda busca de provedor tem as duas ferramentas.
//
// Anthropic: as ferramentas de provedor `web_search_20250305` e `web_fetch_20250910`, executadas
// no provedor. Não as versões de 2026, que ligam sozinhas a execução de código no provedor
// (filtragem dinâmica): isso já é mais que buscar e ler. `fixture`: as mesmas duas ferramentas
// pelo nome, executadas aqui com páginas fixas, sem rede.
//
// OpenAI (platform#1263): a ferramenta de provedor `web_search`, uma só, que busca e, nos modelos
// de raciocínio, também abre e lê páginas. A API não tem tetos separados de buscas e de leituras:
// vale um teto único de chamadas da ferramenta por pedido (`maxToolCalls`), que o pacote aceita
// só como opção de provedor da chamada, não da ferramenta (`WebSearch.providerOptions`).
//
// OpenRouter (platform#1262): a ferramenta de servidor `openrouter:web_search`, só a busca, com o
// motor `exa` fixo. Ela devolve endereço, título e trechos de cada resultado, não a página
// inteira, e roda no OpenRouter: a chamada não traz resultado de ferramenta. O que o provedor
// devolve da busca são as anotações `url_citation` da mensagem, que o AI SDK expõe como `sources`
// do passo, e a contagem das buscas no `usage` do corpo bruto da resposta.
//
// Páginas consultadas (platform#1171): as que as ferramentas de fato devolveram na chamada —
// resultado de busca ou leitura bem-sucedida —, nunca as que o modelo cita no texto. Leitura que
// falhou não entra (o AI SDK a põe em `tool-error`, fora de `toolResults`). No OpenRouter, as
// anotações que o provedor devolve, nunca os endereços escritos no texto.
//
// PROVISÓRIO (platform#1259; sai na workspace#202, pela platform#1264): o "sem busca"
// (`undefined`) do `searchFor`, para provedor de texto sem busca no motor. Nenhum provedor o
// recebe mais; o tipo e o caminho de quem chama saem na platform#1264.
import { anthropic } from '@ai-sdk/anthropic';
import { openai } from '@ai-sdk/openai';
import { openrouter } from '@openrouter/ai-sdk-provider';
import { tool, type generateText, type ToolSet } from 'ai';
import { z } from 'zod';
import type { ResolvedModel } from './model.ts';

/** Opções de provedor de uma chamada, como o `generateText` as recebe. */
type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]['providerOptions']>;

/** Os nomes das únicas ferramentas de uma leitura externa. */
export const READ_TOOL_NAMES = ['web_search', 'web_fetch'] as const;

/** Buscas por chamada; cada uma é cobrada (pricing.ts). Falha também conta para o limite. */
export const MAX_WEB_SEARCHES = 5;
/** Leituras de página por chamada; custam só os tokens do conteúdo. */
export const MAX_WEB_FETCHES = 10;
/** Teto aproximado de tokens de cada página lida (não vale para PDF, segundo o provedor). */
export const MAX_FETCH_CONTENT_TOKENS = 20_000;
/**
 * Chamadas da ferramenta da OpenAI por pedido, buscas e aberturas de página juntas: a API só tem o
 * teto único. A soma dos dois tetos da Anthropic.
 */
export const MAX_OPENAI_TOOL_CALLS = MAX_WEB_SEARCHES + MAX_WEB_FETCHES;
/**
 * Resultados por busca do OpenRouter: o padrão do provedor, fixado no pedido. Até 10 entram no
 * preço da busca (pricing.ts); acima disso cada resultado é cobrado à parte.
 */
export const OPENROUTER_MAX_RESULTS = 5;

/** Resultado de ferramenta de um passo do AI SDK: o nome dela e o que devolveu. */
export type SearchToolResult = { readonly toolName: string; readonly output?: unknown };

/** Fonte de um passo do AI SDK: no OpenRouter, uma anotação `url_citation` da resposta. */
export type SearchSource = {
  readonly sourceType: string;
  readonly url?: string;
  readonly title?: string | undefined;
};

/**
 * O que o AI SDK devolve de cada passo e a busca precisa ler: metadado, resultados de ferramenta,
 * fontes e o corpo bruto da resposta do provedor.
 */
export type SearchStep = {
  readonly providerMetadata?: Readonly<Record<string, unknown>> | undefined;
  readonly toolResults?: readonly SearchToolResult[];
  readonly sources?: readonly SearchSource[];
  readonly response?: { readonly body?: unknown };
};

/** Página que uma ferramenta buscou ou leu na chamada: endereço e título, sem o conteúdo. */
export type ConsultedPage = { readonly url: string; readonly title: string };

export type WebSearch = {
  /** O provedor do modelo que faz a leitura; escolhe o preço da busca. */
  readonly provider: 'fixture' | 'anthropic' | 'openai' | 'openrouter';
  /** As ferramentas do provedor, dentro de READ_TOOL_NAMES: a busca, com ou sem a leitura. */
  readonly tools: ToolSet;
  /** Opções de provedor da chamada que a busca exige (o teto da OpenAI); somam-se às do modelo. */
  readonly providerOptions?: ProviderOptions;
  /**
   * A busca lê o corpo bruto da resposta do provedor (`SearchStep.response.body`). O AI SDK só o
   * guarda nos passos quando a chamada pede (`include.responseBody`).
   */
  readonly readsResponseBody?: true;
  /** Buscas cobradas na chamada, somadas sobre os passos. */
  readonly billableSearches: (steps: readonly SearchStep[]) => number;
  /** Páginas consultadas na chamada, tiradas dos resultados das ferramentas, sem repetição. */
  readonly pages: (steps: readonly SearchStep[]) => ConsultedPage[];
};

/** Ferramenta fora de READ_TOOL_NAMES numa leitura externa: a chamada não acontece. */
export class ToolNotAllowedError extends Error {
  override name = 'ToolNotAllowedError';
}

/** Recusa o conjunto com ferramenta fora de READ_TOOL_NAMES ou sem a de buscar. */
export function assertReadOnlyTools(tools: ToolSet): void {
  const names = Object.keys(tools);
  const allowed: readonly string[] = READ_TOOL_NAMES;
  const extra = names.filter((name) => !allowed.includes(name));
  if (extra.length > 0 || !names.includes('web_search')) {
    throw new ToolNotAllowedError(
      `A leitura externa só busca e lê; ferramentas recebidas: ${names.join(', ') || '(nenhuma)'}`,
    );
  }
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

/** `usage.server_tool_use.web_search_requests` da resposta da Anthropic; ausente conta zero. */
function anthropicSearches(step: SearchStep): number {
  const usage = record(record(step.providerMetadata?.['anthropic'])?.['usage']);
  const requests = record(usage?.['server_tool_use'])?.['web_search_requests'];
  return typeof requests === 'number' && Number.isFinite(requests) ? requests : 0;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** Página achada num resultado de ferramenta; o título pode faltar (leitura sem título). */
type Found = { url: string; title: string | undefined };

/**
 * O que um resultado da Anthropic traz de página: `web_search` devolve a lista de resultados
 * (`url`, `title`); `web_fetch`, o `web_fetch_result` com `url` e o título em `content.title`.
 */
function anthropicFound({ toolName, output }: SearchToolResult): Found[] {
  if (toolName === 'web_search' && Array.isArray(output)) {
    return output.flatMap((item: unknown) => {
      const result = record(item);
      const url = text(result?.['url']);
      return url === undefined ? [] : [{ url, title: text(result?.['title']) }];
    });
  }
  const fetched = record(output);
  if (toolName === 'web_fetch' && fetched?.['type'] === 'web_fetch_result') {
    const url = text(fetched['url']);
    return url === undefined ? [] : [{ url, title: text(record(fetched['content'])?.['title']) }];
  }
  return [];
}

/**
 * Uma página por endereço, na ordem da primeira ocorrência. Sem título na primeira, vale o de
 * outra ocorrência do mesmo endereço (a busca, quando a leitura não traz); sem nenhum, o endereço.
 */
function uniquePages(found: readonly Found[]): ConsultedPage[] {
  const byUrl = new Map<string, string | undefined>();
  for (const { url, title } of found) {
    if (byUrl.get(url) === undefined) byUrl.set(url, title);
  }
  return [...byUrl].map(([url, title]) => ({ url, title: title ?? url }));
}

export function anthropicSearch(): WebSearch {
  return {
    provider: 'anthropic',
    tools: {
      web_search: anthropic.tools.webSearch_20250305({ maxUses: MAX_WEB_SEARCHES }),
      web_fetch: anthropic.tools.webFetch_20250910({
        maxUses: MAX_WEB_FETCHES,
        maxContentTokens: MAX_FETCH_CONTENT_TOKENS,
      }),
    },
    billableSearches: (steps) => steps.reduce((sum, step) => sum + anthropicSearches(step), 0),
    pages: (steps) =>
      uniquePages(steps.flatMap((step) => (step.toolResults ?? []).flatMap(anthropicFound))),
  };
}

/**
 * O resultado do `web_search` da OpenAI no AI SDK: a ação (`search`, `openPage` ou `findInPage`)
 * e, na busca, `sources`, a lista completa de endereços consultados, sem título.
 */
function openaiOutput({ toolName, output }: SearchToolResult) {
  const result = toolName === 'web_search' ? record(output) : undefined;
  return { action: record(result?.['action'])?.['type'], sources: result?.['sources'] };
}

/** Busca cobrada: a ação `search` (a página de preços cobra a busca, não abrir página). */
function openaiSearches(step: SearchStep): number {
  return (step.toolResults ?? []).filter((result) => openaiOutput(result).action === 'search')
    .length;
}

/** Os endereços de `sources` (só os do tipo `url`); a lista não traz título. */
function openaiFound(result: SearchToolResult): Found[] {
  const { sources } = openaiOutput(result);
  if (!Array.isArray(sources)) return [];
  return sources.flatMap((item: unknown) => {
    const source = record(item);
    const url = source?.['type'] === 'url' ? text(source['url']) : undefined;
    return url === undefined ? [] : [{ url, title: undefined }];
  });
}

export function openaiSearch(): WebSearch {
  return {
    provider: 'openai',
    tools: { web_search: openai.tools.webSearch() },
    providerOptions: { openai: { maxToolCalls: MAX_OPENAI_TOOL_CALLS } },
    billableSearches: (steps) => steps.reduce((sum, step) => sum + openaiSearches(step), 0),
    pages: (steps) =>
      uniquePages(steps.flatMap((step) => (step.toolResults ?? []).flatMap(openaiFound))),
  };
}

/** `usage.server_tool_use_details.web_search_requests` do corpo da resposta; ausente conta zero. */
function openrouterSearches(step: SearchStep): number {
  const usage = record(record(step.response?.body)?.['usage']);
  const requests = record(usage?.['server_tool_use_details'])?.['web_search_requests'];
  return typeof requests === 'number' && Number.isFinite(requests) ? requests : 0;
}

/** As anotações `url_citation` do passo; a biblioteca dá título vazio quando o provedor não manda. */
function openrouterFound(step: SearchStep): Found[] {
  return (step.sources ?? []).flatMap((source) => {
    const url = source.sourceType === 'url' ? text(source.url) : undefined;
    return url === undefined ? [] : [{ url, title: text(source.title) }];
  });
}

/**
 * O teto de buscas por pedido (`max_uses` na API) não está no tipo do pacote, que só declara
 * `maxResults`, `searchPrompt` e `engine`. O pacote repassa todo argumento da ferramenta em
 * snake_case, então o teto chega ao pedido; um teste trava o corpo enviado (ADR 0035).
 */
type OpenRouterWebSearchArgs = NonNullable<Parameters<typeof openrouter.tools.webSearch>[0]> & {
  maxUses: number;
};

export function openrouterSearch(): WebSearch {
  const args: OpenRouterWebSearchArgs = {
    engine: 'exa',
    maxResults: OPENROUTER_MAX_RESULTS,
    maxUses: MAX_WEB_SEARCHES,
  };
  return {
    provider: 'openrouter',
    tools: { web_search: openrouter.tools.webSearch(args) },
    // A contagem das buscas só vem no `usage` do corpo bruto.
    readsResponseBody: true,
    billableSearches: (steps) => steps.reduce((sum, step) => sum + openrouterSearches(step), 0),
    pages: (steps) => uniquePages(steps.flatMap(openrouterFound)),
  };
}

/** Página fixa que a busca `fixture` devolve e lê. */
export const FIXTURE_PAGE = {
  url: 'https://fixture.invalid/pagina',
  title: 'Página de teste do modo fixture',
  text: 'Conteúdo de teste do modo fixture: uma página fixa, lida sem rede.',
} as const;

export function fixtureSearch(): WebSearch {
  return {
    provider: 'fixture',
    tools: {
      web_search: tool({
        description: 'Busca na web (modo fixture: resultado fixo, sem rede).',
        inputSchema: z.object({ query: z.string() }),
        execute: () => Promise.resolve([{ url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title }]),
      }),
      web_fetch: tool({
        description: 'Lê uma página da web (modo fixture: página fixa, sem rede).',
        inputSchema: z.object({ url: z.string() }),
        execute: () => Promise.resolve(FIXTURE_PAGE),
      }),
    },
    // O modo simulado não chama o provedor: nenhuma busca é cobrada.
    billableSearches: () => 0,
    // O modelo simulado não chama ferramenta: a página consultada é sempre a fixa.
    pages: () => [{ url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title }],
  };
}

/**
 * A busca do provedor do modelo: a leitura externa usa a do mesmo provedor que a responde.
 *
 * PROVISÓRIO (platform#1259; sai na workspace#202, pela platform#1264): o tipo ainda admite o
 * "sem busca" (`undefined`), que nenhum provedor recebe mais.
 */
export function searchFor(provider: ResolvedModel['provider']): WebSearch | undefined {
  switch (provider) {
    case 'anthropic':
      return anthropicSearch();
    case 'fixture':
      return fixtureSearch();
    case 'openai':
      return openaiSearch();
    case 'openrouter':
      return openrouterSearch();
  }
}
