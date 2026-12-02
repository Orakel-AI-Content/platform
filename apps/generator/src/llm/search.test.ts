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

  it('recusa o conjunto incompleto ou vazio', () => {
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
});

describe('searchFor', () => {
  it('escolhe a busca pelo provedor do modelo', () => {
    expect(searchFor('anthropic').provider).toBe('anthropic');
    expect(searchFor('fixture').provider).toBe('fixture');
  });
});
