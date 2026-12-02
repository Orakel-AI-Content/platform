// Busca do motor (workspace#187, R5; platform#1090; ADR 0035 da raiz): o que a leitura externa de
// uma etapa pode fazer na web. Só buscar e ler: o conjunto de ferramentas é fechado aqui, por
// provedor, e quem chama não acrescenta nem troca ferramenta (`assertReadOnlyTools`).
//
// Anthropic: as ferramentas de provedor `web_search_20250305` e `web_fetch_20250910`, executadas
// no provedor. Não as versões de 2026, que ligam sozinhas a execução de código no provedor
// (filtragem dinâmica): isso já é mais que buscar e ler. `fixture`: as mesmas duas ferramentas
// pelo nome, executadas aqui com páginas fixas, sem rede.
import { anthropic } from '@ai-sdk/anthropic';
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';

/** Os nomes das únicas ferramentas de uma leitura externa. */
export const READ_TOOL_NAMES = ['web_search', 'web_fetch'] as const;

/** Buscas por chamada; cada uma é cobrada (pricing.ts). Falha também conta para o limite. */
export const MAX_WEB_SEARCHES = 5;
/** Leituras de página por chamada; custam só os tokens do conteúdo. */
export const MAX_WEB_FETCHES = 10;
/** Teto aproximado de tokens de cada página lida (não vale para PDF, segundo o provedor). */
export const MAX_FETCH_CONTENT_TOKENS = 20_000;

/** O que o AI SDK devolve de cada passo e a busca precisa ler: o metadado do provedor. */
export type SearchStep = { readonly providerMetadata?: Readonly<Record<string, unknown>> };

export type WebSearch = {
  /** O provedor do modelo que faz a leitura; escolhe o preço da busca. */
  readonly provider: 'fixture' | 'anthropic';
  /** Exatamente as ferramentas de READ_TOOL_NAMES. */
  readonly tools: ToolSet;
  /** Buscas cobradas na chamada, somadas sobre os passos. */
  readonly billableSearches: (steps: readonly SearchStep[]) => number;
};

/** Ferramenta fora de READ_TOOL_NAMES numa leitura externa: a chamada não acontece. */
export class ToolNotAllowedError extends Error {
  override name = 'ToolNotAllowedError';
}

/** Recusa o conjunto que não for exatamente o de buscar e ler. */
export function assertReadOnlyTools(tools: ToolSet): void {
  const names = Object.keys(tools);
  const allowed: readonly string[] = READ_TOOL_NAMES;
  const extra = names.filter((name) => !allowed.includes(name));
  if (extra.length > 0 || names.length !== READ_TOOL_NAMES.length) {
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
  };
}

/** A busca do provedor do modelo: a leitura externa usa a do mesmo provedor que a responde. */
export function searchFor(provider: WebSearch['provider']): WebSearch {
  return provider === 'anthropic' ? anthropicSearch() : fixtureSearch();
}
