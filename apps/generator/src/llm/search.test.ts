import { tool } from 'ai';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  anthropicSearch,
  assertReadOnlyTools,
  FIXTURE_PAGE,
  fixtureSearch,
  READ_TOOL_NAMES,
  searchFor,
  SearchUnavailableError,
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
    expect(searchFor('anthropic').provider).toBe('anthropic');
    expect(searchFor('fixture').provider).toBe('fixture');
  });

  it.each(['openai', 'openrouter'] as const)(
    'provedor sem busca no motor (%s): recusa nomeando-o, sem cair na busca fixture',
    (provider) => {
      let thrown: unknown;
      try {
        searchFor(provider);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(SearchUnavailableError);
      expect(thrown).toMatchObject({ provider });
      expect((thrown as Error).message).toContain(provider);
    },
  );
});
