import { tool } from 'ai';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  anthropicSearch,
  assertReadOnlyTools,
  FIXTURE_PAGE,
  fixtureSearch,
  MAX_OPENAI_TOOL_CALLS,
  openaiSearch,
  openrouterSearch,
  READ_TOOL_NAMES,
  searchFor,
  ToolNotAllowedError,
} from './search.ts';

const extra = tool({
  description: 'Ferramenta que não é de buscar nem de ler.',
  inputSchema: z.object({}),
  execute: () => Promise.resolve('feito'),
});

describe('assertReadOnlyTools', () => {
  it.each([anthropicSearch(), fixtureSearch()])('aceita as ferramentas da busca $provider', (s) => {
    expect(Object.keys(s.tools).sort()).toEqual([...READ_TOOL_NAMES].sort());
    expect(() => {
      assertReadOnlyTools(s.tools);
    }).not.toThrow();
  });

  it('aceita a busca da OpenAI, uma ferramenta só', () => {
    expect(() => {
      assertReadOnlyTools(openaiSearch().tools);
    }).not.toThrow();
  });

  it('aceita só a busca, sem a leitura de página', () => {
    const { web_search: search } = anthropicSearch().tools;
    expect(() => {
      assertReadOnlyTools({ web_search: search! });
    }).not.toThrow();
  });

  it('recusa qualquer ferramenta a mais', () => {
    expect(() => {
      assertReadOnlyTools({ ...anthropicSearch().tools, run_code: extra });
    }).toThrow(ToolNotAllowedError);
  });

  it('recusa trocar uma das duas por outra com o mesmo número de ferramentas', () => {
    const { web_search: search } = anthropicSearch().tools;
    expect(() => {
      assertReadOnlyTools({ web_search: search!, send_email: extra });
    }).toThrow(/só busca e lê/);
  });

  it('recusa o conjunto sem a busca ou vazio', () => {
    const { web_fetch: fetch } = anthropicSearch().tools;
    expect(() => {
      assertReadOnlyTools({ web_fetch: fetch! });
    }).toThrow(ToolNotAllowedError);
    expect(() => {
      assertReadOnlyTools({});
    }).toThrow(/nenhuma/);
  });
});

describe('anthropicSearch', () => {
  it('usa as ferramentas de provedor sem execução de código', () => {
    const { tools } = anthropicSearch();
    expect(tools['web_search']).toMatchObject({
      type: 'provider',
      id: 'anthropic.web_search_20250305',
    });
    expect(tools['web_fetch']).toMatchObject({
      type: 'provider',
      id: 'anthropic.web_fetch_20250910',
    });
  });

  it('soma as buscas cobradas de cada passo; sem o campo, conta zero', () => {
    const step = (requests: unknown) => ({
      providerMetadata: {
        anthropic: { usage: { server_tool_use: { web_search_requests: requests } } },
      },
    });
    expect(anthropicSearch().billableSearches([step(2), step(3), {}, step('x')])).toBe(5);
  });
});

describe('anthropicSearch: páginas consultadas', () => {
  const searched = (...results: { url: string; title: string }[]) => ({
    toolName: 'web_search',
    output: results.map((r) => ({ ...r, type: 'web_search_result', pageAge: null })),
  });
  const fetched = (url: string, title?: string) => ({
    toolName: 'web_fetch',
    output: {
      type: 'web_fetch_result',
      url,
      retrievedAt: null,
      content: { type: 'document', ...(title === undefined ? {} : { title }), source: {} },
    },
  });

  it('devolve endereço e título das páginas buscadas e lidas', () => {
    const pages = anthropicSearch().pages([
      { toolResults: [searched({ url: 'https://a.example/1', title: 'A' })] },
      { toolResults: [fetched('https://b.example/2', 'B')] },
    ]);
    expect(pages).toEqual([
      { url: 'https://a.example/1', title: 'A' },
      { url: 'https://b.example/2', title: 'B' },
    ]);
  });

  it('lista uma vez a página consultada mais de uma vez; o título da busca cobre a leitura sem título', () => {
    const pages = anthropicSearch().pages([
      {
        toolResults: [
          fetched('https://a.example/1'),
          searched({ url: 'https://a.example/1', title: 'A' }),
          searched({ url: 'https://a.example/1', title: 'A de novo' }),
        ],
      },
    ]);
    expect(pages).toEqual([{ url: 'https://a.example/1', title: 'A' }]);
  });

  it('sem título em nenhuma ocorrência, usa o endereço', () => {
    expect(anthropicSearch().pages([{ toolResults: [fetched('https://c.example/3')] }])).toEqual([
      { url: 'https://c.example/3', title: 'https://c.example/3' },
    ]);
  });

  it('ignora resultado sem endereço, de outra ferramenta ou fora do formato, e passo sem resultado', () => {
    const pages = anthropicSearch().pages([
      {},
      {
        toolResults: [
          { toolName: 'web_search', output: [{ title: 'sem endereço' }, null, 'x'] },
          {
            toolName: 'web_fetch',
            output: { type: 'web_fetch_tool_result_error', url: 'https://e.example' },
          },
          { toolName: 'outra', output: [{ url: 'https://f.example', title: 'F' }] },
          { toolName: 'web_search', output: 'texto' },
        ],
      },
    ]);
    expect(pages).toEqual([]);
  });
});

describe('openaiSearch', () => {
  /** Resultado do `web_search` da OpenAI como o AI SDK o põe em `toolResults`. */
  const searched = (...sources: unknown[]) => ({
    toolName: 'web_search',
    output: { action: { type: 'search', query: 'roseiras' }, sources },
  });
  const opened = (url: string) => ({
    toolName: 'web_search',
    output: { action: { type: 'openPage', url } },
  });

  it('usa só a ferramenta de busca da OpenAI, com o teto único de chamadas no pedido', () => {
    const { tools, providerOptions } = openaiSearch();
    expect(Object.keys(tools)).toEqual(['web_search']);
    expect(tools['web_search']).toMatchObject({ type: 'provider', id: 'openai.web_search' });
    expect(MAX_OPENAI_TOOL_CALLS).toBe(15);
    expect(providerOptions).toEqual({ openai: { maxToolCalls: 15 } });
  });

  it('conta as ações de busca de todos os passos; abrir ou procurar na página não é cobrado', () => {
    const findInPage = {
      toolName: 'web_search',
      output: { action: { type: 'findInPage', url: 'https://a.example', pattern: 'x' } },
    };
    const steps = [
      { toolResults: [searched(), opened('https://a.example'), findInPage] },
      {},
      { toolResults: [searched(), { toolName: 'outra', output: { action: { type: 'search' } } }] },
    ];
    expect(openaiSearch().billableSearches(steps)).toBe(2);
  });

  it('tira as fontes de `sources`, uma vez por endereço, com o endereço como título', () => {
    const pages = openaiSearch().pages([
      {
        toolResults: [
          searched(
            { type: 'url', url: 'https://a.example/1' },
            { type: 'api', name: 'oai-weather' },
            { type: 'url', url: 'https://b.example/2' },
          ),
        ],
      },
      { toolResults: [searched({ type: 'url', url: 'https://a.example/1' })] },
    ]);
    expect(pages).toEqual([
      { url: 'https://a.example/1', title: 'https://a.example/1' },
      { url: 'https://b.example/2', title: 'https://b.example/2' },
    ]);
  });

  it('ignora ação sem `sources`, fonte fora do formato e resultado de outra ferramenta', () => {
    const pages = openaiSearch().pages([
      {},
      {
        toolResults: [
          opened('https://c.example'),
          searched({ type: 'url' }, { type: 'url', url: '  ' }, null, 'x'),
          { toolName: 'web_search', output: { action: { type: 'search' }, sources: 'x' } },
          { toolName: 'outra', output: { sources: [{ type: 'url', url: 'https://d.example' }] } },
        ],
      },
    ]);
    expect(pages).toEqual([]);
  });
});

describe('openrouterSearch', () => {
  /** Fonte de um passo, como o pacote a monta de uma anotação `url_citation`. */
  const cited = (url: string, title = '') => ({ type: 'source', sourceType: 'url', url, title });
  /** Passo com a contagem de buscas no `usage` do corpo bruto da resposta. */
  const answered = (requests: unknown) => ({
    response: { body: { usage: { server_tool_use_details: { web_search_requests: requests } } } },
  });

  it('usa só a ferramenta de busca do OpenRouter, com o motor exa e os tetos no pedido', () => {
    const { tools, providerOptions, readsResponseBody } = openrouterSearch();
    expect(Object.keys(tools)).toEqual(['web_search']);
    expect(tools['web_search']).toMatchObject({
      type: 'provider',
      id: 'openrouter.web_search',
      args: { engine: 'exa', maxResults: 5, maxUses: 5 },
    });
    expect(providerOptions).toBeUndefined();
    // A contagem das buscas vem do corpo bruto, que a chamada precisa pedir ao AI SDK.
    expect(readsResponseBody).toBe(true);
    expect(() => {
      assertReadOnlyTools(tools);
    }).not.toThrow();
  });

  it('soma as buscas cobradas que o corpo da resposta de cada passo informa', () => {
    expect(openrouterSearch().billableSearches([answered(2), {}, answered(1)])).toBe(3);
  });

  it('conta zero sem o campo, com o corpo fora do formato ou com valor que não é número', () => {
    const steps = [
      {},
      { response: {} },
      { response: { body: 'texto' } },
      { response: { body: { usage: {} } } },
      answered('3'),
      answered(Number.NaN),
      // A contagem da Anthropic no metadado não vale para o OpenRouter.
      {
        providerMetadata: { anthropic: { usage: { server_tool_use: { web_search_requests: 4 } } } },
      },
    ];
    expect(openrouterSearch().billableSearches(steps)).toBe(0);
  });

  it('tira as fontes das anotações de todos os passos, uma vez por endereço', () => {
    const pages = openrouterSearch().pages([
      { sources: [cited('https://a.example/1', 'Página A'), cited('https://b.example/2', 'B')] },
      { sources: [cited('https://a.example/1', 'Outro título')] },
    ]);
    expect(pages).toEqual([
      { url: 'https://a.example/1', title: 'Página A' },
      { url: 'https://b.example/2', title: 'B' },
    ]);
  });

  it('anotação sem título usa o de outra ocorrência do endereço ou, sem nenhum, o endereço', () => {
    const pages = openrouterSearch().pages([
      { sources: [cited('https://a.example/1'), cited('https://b.example/2', '  ')] },
      { sources: [cited('https://a.example/1', 'Página A')] },
    ]);
    expect(pages).toEqual([
      { url: 'https://a.example/1', title: 'Página A' },
      { url: 'https://b.example/2', title: 'https://b.example/2' },
    ]);
  });

  it('ignora fonte que não é endereço, endereço vazio e resultado de ferramenta', () => {
    const pages = openrouterSearch().pages([
      {},
      {
        sources: [{ sourceType: 'document', title: 'Arquivo' }, cited('  '), { sourceType: 'url' }],
        toolResults: [{ toolName: 'web_search', output: [{ url: 'https://c.example' }] }],
      },
    ]);
    expect(pages).toEqual([]);
  });
});

describe('fixtureSearch', () => {
  it('busca e lê a página fixa sem rede, e não cobra busca', async () => {
    const { tools, billableSearches } = fixtureSearch();
    const options = { toolCallId: 't', messages: [], context: {} };
    await expect(tools['web_search']?.execute?.({ query: 'q' }, options)).resolves.toEqual([
      { url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title },
    ]);
    await expect(
      tools['web_fetch']?.execute?.({ url: FIXTURE_PAGE.url }, options),
    ).resolves.toEqual(FIXTURE_PAGE);
    expect(billableSearches([{}])).toBe(0);
  });

  it('a página consultada é a fixa', () => {
    expect(fixtureSearch().pages([])).toEqual([
      { url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title },
    ]);
  });
});

describe('searchFor', () => {
  it('escolhe a busca pelo provedor do modelo', () => {
    expect(searchFor('anthropic')?.provider).toBe('anthropic');
    expect(searchFor('openai')?.provider).toBe('openai');
    expect(searchFor('openrouter')?.provider).toBe('openrouter');
    expect(searchFor('fixture')?.provider).toBe('fixture');
  });
});
