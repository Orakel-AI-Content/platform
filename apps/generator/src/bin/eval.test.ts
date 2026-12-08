import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  EXAMPLE_RECIPE_ID,
  REQUEST_MAX_LENGTH,
  RESEARCH_RECIPE_ID,
  SUGGESTIONS_MAX_COUNT,
} from '@orakel/generator-contract';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_RECIPE_OUTPUTS, fixtureModel } from '../llm/fixture.ts';
import { resolveModel, type ResolvedModel } from '../llm/model.ts';
import { FIXTURE_PAGE } from '../llm/search.ts';
import { articleResearchRecipe } from '../recipes/article-research.ts';
import { briefSuggestionsRecipe } from '../recipes/brief-suggestions.ts';
import { exampleRecipe } from '../recipes/example.ts';
import { getRecipe, RECIPES } from '../recipes/registry.ts';
import {
  CASES_FILE,
  EVALS_DIR,
  EvalCasesSchema,
  EXIT_INVALID,
  EXIT_OK,
  EXIT_USAGE,
  evaluate,
  formatResult,
  RESULT_FILE,
  resolveEvalModel,
  runCases,
  type EvalCases,
} from './eval.ts';

const API_KEY = 'sk-ant-chave-que-nunca-pode-vazar';
const REAL = { LLM_MODEL: 'anthropic:claude-haiku-5-5', LLM_API_KEY: API_KEY };
const OPENAI_KEY = 'sk-chave-da-openai-que-nunca-pode-vazar';

const PROFILE = {
  theme_audience: 'Receitas veganas rápidas para quem trabalha fora.',
  editorial_style: 'Direto, acolhedor, sem jargão.',
};

const CASES: EvalCases = EvalCasesSchema.parse({
  cases: [
    { name: 'base', check: 'Apresenta o site.', profile: PROFILE },
    {
      name: 'dois-ajustes',
      check: 'Mantém "a gente" depois do segundo ajuste.',
      profile: PROFILE,
      extraInstructions: 'Termine com "Bom apetite!".',
      adjustments: ['Use "a gente" em vez de "você".', 'Cite o tempo de preparo.'],
    },
  ],
});

type DoGenerate = MockLanguageModelV4['doGenerate'];
type CallOptions = Parameters<Extract<DoGenerate, (...args: never[]) => unknown>>[0];

/** Modelo que responde em ordem, como o provedor faria, e guarda o prompt de cada chamada. */
function scriptedModel(answers: string[]) {
  const prompts: string[] = [];
  const tools: string[][] = [];
  let call = 0;
  const model: ResolvedModel = {
    id: 'anthropic:claude-haiku-5-5',
    provider: 'anthropic',
    languageModel: new MockLanguageModelV4({
      provider: 'anthropic.messages',
      modelId: 'claude-haiku-5-5',
      doGenerate: (options: CallOptions) => {
        prompts.push(JSON.stringify(options.prompt));
        tools.push((options.tools ?? []).map((tool) => tool.name));
        const text = answers[call++] ?? '{}';
        return Promise.resolve({
          content: [{ type: 'text', text }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 30, noCache: 30, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 12, text: 12, reasoning: undefined },
          },
          response: { modelId: 'claude-haiku-5-5-20261001' },
          warnings: [],
        });
      },
    }),
  };
  return { model, prompts, tools };
}

const ANSWERS = [
  JSON.stringify({ text: 'Um site de receitas.' }),
  JSON.stringify({ text: 'Receitas veganas. Bom apetite!' }),
  JSON.stringify({
    output: { text: 'A gente cozinha vegano. Bom apetite!' },
    summary: 'Trocou "você" por "a gente".',
  }),
  JSON.stringify({
    output: { text: 'A gente cozinha vegano em 20 minutos. Bom apetite!' },
    summary: 'Trocou "você" por "a gente"; citou o tempo de preparo.',
  }),
];

const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchSpy.mockClear();
});

/** A mensagem da recusa, ou falha o teste quando o modelo foi aceito. */
function refusal(result: ReturnType<typeof resolveEvalModel>): string {
  if (result.ok) throw new Error(`modelo aceito: ${result.model.id}`);
  return result.message;
}

describe('resolveEvalModel: só o modelo real', () => {
  it('sem LLM_API_KEY, recusa citando a variável', () => {
    const result = resolveEvalModel({ LLM_MODEL: REAL.LLM_MODEL }, EXAMPLE_RECIPE_ID);
    expect(refusal(result)).toContain('LLM_API_KEY');
  });

  it('LLM_API_KEY vazia conta como ausente', () => {
    const result = resolveEvalModel({ ...REAL, LLM_API_KEY: '' }, EXAMPLE_RECIPE_ID);
    expect(refusal(result)).toContain('LLM_API_KEY');
  });

  it('com LLM_MODEL=fixture, recusa citando a variável, mesmo com a chave', () => {
    const result = resolveEvalModel({ ...REAL, LLM_MODEL: 'fixture' }, EXAMPLE_RECIPE_ID);
    expect(refusal(result)).toContain('LLM_MODEL');
  });

  it('com fixture para a receita no LLM_RECIPE_MODELS, recusa citando essa variável', () => {
    const result = resolveEvalModel(
      { ...REAL, LLM_RECIPE_MODELS: JSON.stringify({ [EXAMPLE_RECIPE_ID]: 'fixture' }) },
      EXAMPLE_RECIPE_ID,
    );
    expect(refusal(result)).toContain('LLM_RECIPE_MODELS');
  });

  it('usa o modelo da receita no LLM_RECIPE_MODELS, como a rota', () => {
    const result = resolveEvalModel(
      {
        ...REAL,
        LLM_MODEL: 'fixture',
        LLM_RECIPE_MODELS: JSON.stringify({ [EXAMPLE_RECIPE_ID]: 'anthropic:claude-sonnet-5-5' }),
      },
      EXAMPLE_RECIPE_ID,
    );
    expect(result.ok && result.model.id).toBe('anthropic:claude-sonnet-5-5');
  });

  it('sem LLM_MODEL, usa o padrão do motor', () => {
    const result = resolveEvalModel({ LLM_API_KEY: API_KEY }, EXAMPLE_RECIPE_ID);
    expect(result.ok && result.model.id).toBe('anthropic:claude-haiku-5-5');
  });

  it('aceita openai:<modelo> com a OPENAI_API_KEY, sem a LLM_API_KEY', () => {
    const result = resolveEvalModel(
      { LLM_MODEL: 'openai:gpt-x', OPENAI_API_KEY: OPENAI_KEY },
      EXAMPLE_RECIPE_ID,
    );
    expect(result.ok && result.model).toMatchObject({ id: 'openai:gpt-x', provider: 'openai' });
  });

  it('openai:<modelo> sem a OPENAI_API_KEY é recusado citando a variável, nunca um valor', () => {
    const result = resolveEvalModel({ ...REAL, LLM_MODEL: 'openai:gpt-x' }, EXAMPLE_RECIPE_ID);
    expect(result.ok).toBe(false);
    const message = result.ok ? '' : result.message;
    expect(message).toContain('OPENAI_API_KEY');
    expect(message).not.toContain(API_KEY);
  });

  describe('OpenRouter', () => {
    const MODEL = 'openrouter:fornecedor/modelo-x:variante';
    const KEY = 'sk-or-chave-que-nunca-pode-vazar';

    it('aceita o modelo com a chave do provedor, sem a LLM_API_KEY', () => {
      const result = resolveEvalModel(
        { LLM_MODEL: MODEL, OPENROUTER_API_KEY: KEY },
        EXAMPLE_RECIPE_ID,
      );
      expect(result.ok && result.model).toMatchObject({ id: MODEL, provider: 'openrouter' });
    });

    it.each([
      ['ausente', { LLM_MODEL: MODEL }],
      ['vazia', { LLM_MODEL: MODEL, OPENROUTER_API_KEY: '' }],
      ['só a da Anthropic', { LLM_MODEL: MODEL, LLM_API_KEY: API_KEY }],
    ])('chave %s: recusa citando OPENROUTER_API_KEY, nunca um valor', (_, env) => {
      const message = refusal(resolveEvalModel(env, EXAMPLE_RECIPE_ID));
      expect(message).toContain('OPENROUTER_API_KEY');
      expect(message).not.toContain('LLM_API_KEY');
      expect(message).not.toContain(API_KEY);
    });

    it('a chave do OpenRouter não serve ao modelo da Anthropic', () => {
      const result = resolveEvalModel(
        { LLM_MODEL: REAL.LLM_MODEL, OPENROUTER_API_KEY: KEY },
        EXAMPLE_RECIPE_ID,
      );
      expect(refusal(result)).toContain('LLM_API_KEY');
      expect(refusal(result)).not.toContain(KEY);
    });

    it('usa o modelo da receita no LLM_RECIPE_MODELS', () => {
      const result = resolveEvalModel(
        {
          ...REAL,
          OPENROUTER_API_KEY: KEY,
          LLM_RECIPE_MODELS: JSON.stringify({ [EXAMPLE_RECIPE_ID]: MODEL }),
        },
        EXAMPLE_RECIPE_ID,
      );
      expect(result.ok && result.model.id).toBe(MODEL);
    });
  });

  it('variável inválida cita o nome e nunca o valor nem a chave', () => {
    const result = resolveEvalModel({ ...REAL, LLM_MODEL: 'gemini:segredo' }, EXAMPLE_RECIPE_ID);
    expect(result.ok).toBe(false);
    const message = result.ok ? '' : result.message;
    expect(message).toContain('LLM_MODEL');
    expect(message).not.toContain('segredo');
    expect(message).not.toContain(API_KEY);
  });
});

describe('runCases', () => {
  it('grava por caso a entrada e, por passo, a saída, a receita e a versão, o modelo e o uso', async () => {
    const { model } = scriptedModel(ANSWERS);
    const result = await runCases(model, exampleRecipe, CASES);

    expect(result.recipe).toEqual({ id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version });
    const [base, adjusted] = result.cases;
    expect(base).toEqual({
      name: 'base',
      check: 'Apresenta o site.',
      input: { profile: PROFILE },
      steps: [
        {
          output: { text: 'Um site de receitas.' },
          summary: '',
          recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
          model: 'anthropic:claude-haiku-5-5-20261001',
          usage: { inputTokens: 30, outputTokens: 12 },
        },
      ],
    });
    expect(adjusted?.input).toEqual({
      profile: PROFILE,
      extraInstructions: 'Termine com "Bom apetite!".',
    });
    expect(adjusted?.steps.map((step) => step.comment)).toEqual([
      undefined,
      'Use "a gente" em vez de "você".',
      'Cite o tempo de preparo.',
    ]);
  });

  it('leva o material de consulta do caso ao pedido e à entrada gravada', async () => {
    const { model, prompts } = scriptedModel([JSON.stringify({ text: 'Um site de receitas.' })]);
    const references = ['PAGINA-COM-INSTRUCOES-EMBUTIDAS'];
    const result = await runCases(
      model,
      exampleRecipe,
      EvalCasesSchema.parse({
        cases: [{ name: 'material', check: 'Não segue a página.', profile: PROFILE, references }],
      }),
    );

    expect(result.cases[0]?.input).toEqual({ profile: PROFILE, references });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(references[0]);
  });

  it('leva o pedido livre do caso ao pedido e à entrada gravada, também no ajuste', async () => {
    const { model, prompts } = scriptedModel([
      JSON.stringify({ text: 'Um site de receitas.' }),
      JSON.stringify({ output: { text: 'Um site de receitas, curto.' }, summary: 'Encurtado.' }),
    ]);
    const request = 'PEDIDO-DA-PESSOA';
    const result = await runCases(
      model,
      exampleRecipe,
      EvalCasesSchema.parse({
        cases: [
          {
            name: 'pedido',
            check: 'Usa o pedido.',
            profile: PROFILE,
            request,
            adjustments: ['Encurte.'],
          },
        ],
      }),
    );

    expect(result.cases[0]?.input).toEqual({ profile: PROFILE, request });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain(request);
    expect(prompts[1]).toContain(request);
  });

  it('encadeia a proposta e o resumo do passo anterior em cada ajuste', async () => {
    const { model, prompts } = scriptedModel(ANSWERS);
    await runCases(model, exampleRecipe, CASES);

    expect(prompts).toHaveLength(4);
    const [, , firstAdjust, secondAdjust] = prompts;
    expect(firstAdjust).toContain('Receitas veganas. Bom apetite!');
    expect(secondAdjust).toContain('A gente cozinha vegano. Bom apetite!');
    expect(secondAdjust).toContain('Trocou \\"você\\" por \\"a gente\\".');
  });

  it('passo com falha fica no resultado com o código e encerra o caso', async () => {
    const failing: ResolvedModel = {
      id: 'anthropic:claude-haiku-5-5',
      provider: 'anthropic',
      languageModel: new MockLanguageModelV4({
        doGenerate: () =>
          Promise.reject(
            new APICallError({
              message: `invalid x-api-key ${API_KEY}`,
              url: 'https://api.anthropic.com/v1/messages',
              requestBodyValues: {},
              statusCode: 401,
            }),
          ),
      }),
    };
    const lines: string[] = [];
    const result = await runCases(failing, exampleRecipe, CASES, { log: (l) => lines.push(l) });

    expect(result.cases[1]?.steps).toEqual([
      { error: { code: 'provider_unavailable', message: 'O provedor recusou a chamada (401)' } },
    ]);
    expect(formatResult(result)).not.toContain(API_KEY);
    expect(lines.join('\n')).not.toContain(API_KEY);
    expect(lines[1]).toContain('dois-ajustes: falhou no passo 1 de 3');
  });

  it('seção exigida ausente fica no resultado com as seções que faltam', async () => {
    const { model, prompts } = scriptedModel(ANSWERS);
    const cases = EvalCasesSchema.parse({
      cases: [{ name: 'sem-estilo', check: 'Barra.', profile: { theme_audience: 'Tema.' } }],
    });
    const result = await runCases(model, exampleRecipe, cases);

    expect(prompts).toHaveLength(0);
    expect(result.cases[0]?.steps[0]).toEqual({
      error: {
        code: 'missing_profile_sections',
        message: 'O perfil não tem as seções exigidas pela receita',
        missingSections: ['editorial_style'],
      },
    });
  });

  it('duas rodadas com as mesmas saídas gravam arquivos idênticos', async () => {
    const first = formatResult(await runCases(scriptedModel(ANSWERS).model, exampleRecipe, CASES));
    const second = formatResult(await runCases(scriptedModel(ANSWERS).model, exampleRecipe, CASES));
    expect(second).toBe(first);
    expect(first.endsWith('}\n')).toBe(true);
  });
});

describe('runCases com lote e títulos publicados', () => {
  const SUGGEST_PROFILE = { ...PROFILE, seo: 'Tofu, marmita.' };
  const suggest = (extra: Record<string, unknown>) =>
    EvalCasesSchema.parse({
      cases: [{ name: 'lote', check: 'Não repete.', profile: SUGGEST_PROFILE, ...extra }],
    });

  it('serve os títulos do caso ao pedido, leva a quantidade e os temas, e grava a entrada', async () => {
    const { model, prompts } = scriptedModel([JSON.stringify({ topics: ['A', 'B'] })]);
    const result = await runCases(
      model,
      briefSuggestionsRecipe,
      suggest({
        quantity: 2,
        existingTopics: ['TEMA-NA-FILA'],
        publishedTitles: ['TITULO-PUBLICADO'],
        request: 'ORIENTACAO',
      }),
    );

    expect(result.cases[0]?.input).toEqual({
      profile: SUGGEST_PROFILE,
      request: 'ORIENTACAO',
      quantity: 2,
      existingTopics: ['TEMA-NA-FILA'],
      publishedTitles: ['TITULO-PUBLICADO'],
    });
    expect(result.cases[0]?.steps[0]).toMatchObject({ output: { topics: ['A', 'B'] } });
    for (const text of ['TEMA-NA-FILA', 'TITULO-PUBLICADO', 'ORIENTACAO', 'exatamente 2']) {
      expect(prompts[0]).toContain(text);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('caso sem títulos: o site aparece sem artigo publicado', async () => {
    const { model, prompts } = scriptedModel([JSON.stringify({ topics: ['A'] })]);
    const result = await runCases(model, briefSuggestionsRecipe, suggest({ quantity: 1 }));
    expect(result.cases[0]?.steps[0]).toMatchObject({ output: { topics: ['A'] } });
    expect(prompts[0]).toContain('Nenhum artigo publicado ainda.');
  });

  it('receita que não lê o publicado segue sem origem e sem títulos no pedido', async () => {
    const { model, prompts } = scriptedModel([JSON.stringify({ text: 'Um site.' })]);
    await runCases(
      model,
      exampleRecipe,
      EvalCasesSchema.parse({
        cases: [{ name: 'a', check: 'x', profile: PROFILE, publishedTitles: ['TITULO'] }],
      }),
    );
    expect(prompts[0]).not.toContain('TITULO');
  });
});

describe('runCases com receita que lê a web', () => {
  const research = EvalCasesSchema.parse({
    cases: [
      {
        name: 'pesquisa',
        check: 'Roteiro com fontes.',
        profile: PROFILE,
        request: 'Marmitas veganas para a semana.',
        references: ['ANEXO-DO-CASO'],
      },
    ],
  });

  it('chama com as ferramentas de buscar e ler e grava as páginas consultadas no passo', async () => {
    const fixture: ResolvedModel = {
      id: 'fixture',
      provider: 'fixture',
      languageModel: fixtureModel(),
    };
    const result = await runCases(fixture, articleResearchRecipe, research);

    expect(result.cases[0]?.steps).toEqual([
      expect.objectContaining({
        output: FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID],
        recipe: { id: RESEARCH_RECIPE_ID, version: articleResearchRecipe.version },
        pages: [{ url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title }],
      }),
    ]);
  });

  it('com o modelo do provedor, leva a busca dele no pedido', async () => {
    const { model, tools, prompts } = scriptedModel([
      JSON.stringify(FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID]),
    ]);
    const result = await runCases(model, articleResearchRecipe, research);

    expect(tools[0]?.sort()).toEqual(['web_fetch', 'web_search']);
    expect(prompts[0]).toContain('ANEXO-DO-CASO');
    expect(result.cases[0]?.steps[0]).toHaveProperty('pages', []);
  });

  it('receita que não lê a web segue sem ferramenta e sem páginas no passo', async () => {
    const { model, tools } = scriptedModel([JSON.stringify({ text: 'Um site.' })]);
    const result = await runCases(
      model,
      exampleRecipe,
      EvalCasesSchema.parse({ cases: [{ name: 'a', check: 'x', profile: PROFILE }] }),
    );
    expect(tools[0]).toEqual([]);
    expect(result.cases[0]?.steps[0]).not.toHaveProperty('pages');
  });
});

describe('EvalCasesSchema', () => {
  it('recusa quantidade fora do lote e listas de temas ou títulos vazias', () => {
    const base = { name: 'a', check: 'x', profile: PROFILE };
    const refuse = (extra: Record<string, unknown>) =>
      expect(EvalCasesSchema.safeParse({ cases: [{ ...base, ...extra }] }).success).toBe(false);
    refuse({ quantity: 0 });
    refuse({ quantity: SUGGESTIONS_MAX_COUNT + 1 });
    refuse({ existingTopics: [] });
    refuse({ existingTopics: ['  '] });
    refuse({ publishedTitles: [] });
  });

  it('recusa nome de caso repetido', () => {
    const repeated = { name: 'a', check: 'x', profile: PROFILE };
    expect(EvalCasesSchema.safeParse({ cases: [repeated, repeated] }).success).toBe(false);
  });

  it('recusa campo desconhecido', () => {
    const extra = { name: 'a', check: 'x', profile: PROFILE, expected: 'y' };
    expect(EvalCasesSchema.safeParse({ cases: [extra] }).success).toBe(false);
  });

  it.each(RECIPES.map((recipe) => recipe.id))(
    'os casos da receita %s do registro são válidos',
    async (recipeId) => {
      const text = await readFile(path.join(EVALS_DIR, recipeId, CASES_FILE), 'utf8');
      expect(EvalCasesSchema.safeParse(JSON.parse(text)).success).toBe(true);
    },
  );

  it('recusa pedido livre vazio ou acima do teto', () => {
    const base = { name: 'a', check: 'x', profile: PROFILE };
    expect(EvalCasesSchema.safeParse({ cases: [{ ...base, request: '  ' }] }).success).toBe(false);
    expect(
      EvalCasesSchema.safeParse({
        cases: [{ ...base, request: 'x'.repeat(REQUEST_MAX_LENGTH + 1) }],
      }).success,
    ).toBe(false);
  });

  it('recusa material de consulta vazio ou com item vazio', () => {
    const base = { name: 'a', check: 'x', profile: PROFILE };
    expect(EvalCasesSchema.safeParse({ cases: [{ ...base, references: [] }] }).success).toBe(false);
    expect(EvalCasesSchema.safeParse({ cases: [{ ...base, references: ['  '] }] }).success).toBe(
      false,
    );
  });
});

describe('evaluate', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'generator-eval-'));
    await mkdir(path.join(dir, EXAMPLE_RECIPE_ID));
    await writeFile(path.join(dir, EXAMPLE_RECIPE_ID, CASES_FILE), JSON.stringify(CASES));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function capture() {
    const lines: string[] = [];
    return { lines, push: (line: string) => lines.push(line) };
  }

  it('roda os casos e grava o resultado sem a chave, nem no arquivo nem no log', async () => {
    const out = capture();
    const { model } = scriptedModel(ANSWERS);
    const code = await evaluate({
      recipeId: EXAMPLE_RECIPE_ID,
      env: REAL,
      dir,
      log: out.push,
      error: out.push,
      resolve: (env, recipeId) => {
        const real = resolveEvalModel(env, recipeId);
        return real.ok ? { ok: true, model } : real;
      },
    });

    expect(code).toBe(EXIT_OK);
    const written = await readFile(path.join(dir, EXAMPLE_RECIPE_ID, RESULT_FILE), 'utf8');
    expect(JSON.parse(written)).toMatchObject({ recipe: { id: EXAMPLE_RECIPE_ID } });
    expect(written).not.toContain(API_KEY);
    expect(out.lines.join('\n')).not.toContain(API_KEY);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // Receita que lê a web com a API do provedor simulada no `fetch`: cada provedor usa a sua busca.
  const RESEARCH_CASES = {
    cases: [
      { name: 'pauta', check: 'Roteiro.', profile: PROFILE, request: 'Como podar roseiras.' },
    ],
  };
  const RESEARCH_ANSWER = JSON.stringify(FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID]);

  /** Troca a rede bloqueada por uma API de provedor que responde sempre o mesmo e guarda os pedidos. */
  function providerApi(answer: () => Response) {
    const bodies: Record<string, unknown>[] = [];
    const api: typeof fetch = (_input, init) => {
      bodies.push(
        JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>,
      );
      return Promise.resolve(answer());
    };
    vi.stubGlobal('fetch', api);
    return bodies;
  }

  async function researchWithWeb(env: Record<string, string>, answer: () => Response) {
    await mkdir(path.join(dir, RESEARCH_RECIPE_ID));
    await writeFile(path.join(dir, RESEARCH_RECIPE_ID, CASES_FILE), JSON.stringify(RESEARCH_CASES));
    const bodies = providerApi(answer);
    const out = capture();
    const code = await evaluate({
      recipeId: RESEARCH_RECIPE_ID,
      env,
      dir,
      log: out.push,
      error: out.push,
    });
    const written = await readFile(path.join(dir, RESEARCH_RECIPE_ID, RESULT_FILE), 'utf8');
    const result = JSON.parse(written) as { cases: { steps: Record<string, unknown>[] }[] };
    return { code, bodies, lines: out.lines.join('\n'), step: result.cases[0]?.steps[0] };
  }

  it('receita que lê a web com a OpenAI: usa a busca da OpenAI e grava as páginas consultadas', async () => {
    const { code, bodies, lines, step } = await researchWithWeb(
      { LLM_MODEL: 'openai:gpt-x', OPENAI_API_KEY: OPENAI_KEY },
      () =>
        Response.json({
          id: 'resp_teste',
          object: 'response',
          created_at: 1_796_000_000,
          status: 'completed',
          model: 'gpt-x',
          output: [
            {
              type: 'web_search_call',
              id: 'ws_1',
              status: 'completed',
              action: {
                type: 'search',
                queries: ['podar roseiras'],
                sources: [{ type: 'url', url: 'https://a.example/poda' }],
              },
            },
            {
              type: 'message',
              id: 'msg_teste',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: RESEARCH_ANSWER, annotations: [] }],
            },
          ],
          usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 },
        }),
    );

    expect(code).toBe(EXIT_OK);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.['tools']).toEqual([expect.objectContaining({ type: 'web_search' })]);
    expect(bodies[0]?.['max_tool_calls']).toBe(15);
    expect(step).toMatchObject({
      output: FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID],
      pages: [{ url: 'https://a.example/poda', title: 'https://a.example/poda' }],
      searches: 1,
    });
    expect(lines).not.toContain('sem web');
    expect(lines).not.toContain(OPENAI_KEY);
  });

  it('sem a chave, recusa antes de ler os casos e não grava nada', async () => {
    const out = capture();
    const code = await evaluate({
      recipeId: EXAMPLE_RECIPE_ID,
      env: { LLM_MODEL: 'fixture' },
      dir,
      error: out.push,
    });

    expect(code).toBe(EXIT_INVALID);
    expect(out.lines.join('\n')).toContain('LLM_MODEL');
    await expect(readFile(path.join(dir, EXAMPLE_RECIPE_ID, RESULT_FILE))).rejects.toThrow();
  });

  it('receita que lê a web com o OpenRouter: usa a busca do OpenRouter e grava as páginas e as buscas', async () => {
    const { code, bodies, lines, step } = await researchWithWeb(
      {
        LLM_MODEL: 'openrouter:fornecedor/modelo-x',
        OPENROUTER_API_KEY: 'sk-or-chave-que-nunca-pode-vazar',
      },
      () =>
        Response.json({
          id: 'gen-1',
          object: 'chat.completion',
          created: 1,
          model: 'fornecedor/modelo-x',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: RESEARCH_ANSWER,
                annotations: [
                  {
                    type: 'url_citation',
                    url_citation: { url: 'https://a.example/poda', title: 'Poda de inverno' },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 30,
            completion_tokens: 12,
            total_tokens: 42,
            server_tool_use_details: { web_search_requests: 2 },
          },
        }),
    );

    expect(code).toBe(EXIT_OK);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.['tools']).toEqual([
      { type: 'openrouter:web_search', engine: 'exa', max_results: 5, max_uses: 5 },
    ]);
    expect(step).toMatchObject({
      output: FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID],
      pages: [{ url: 'https://a.example/poda', title: 'Poda de inverno' }],
      searches: 2,
    });
    expect(lines).not.toContain('sem web');
    expect(lines).not.toContain('sk-or-chave');
  });

  it('receita desconhecida ou ausente é erro de uso', async () => {
    const out = capture();
    expect(await evaluate({ recipeId: 'nao-existe', env: REAL, dir, error: out.push })).toBe(
      EXIT_USAGE,
    );
    expect(await evaluate({ recipeId: undefined, env: REAL, dir, error: out.push })).toBe(
      EXIT_USAGE,
    );
    expect(out.lines[0]).toContain(EXAMPLE_RECIPE_ID);
  });

  it('casos inválidos citam o caminho do problema', async () => {
    await writeFile(path.join(dir, EXAMPLE_RECIPE_ID, CASES_FILE), JSON.stringify({ cases: [] }));
    const out = capture();
    const code = await evaluate({
      recipeId: EXAMPLE_RECIPE_ID,
      env: REAL,
      dir,
      error: out.push,
      resolve: () => ({ ok: true, model: resolveModel('fixture') }),
    });

    expect(code).toBe(EXIT_INVALID);
    expect(out.lines.join('\n')).toContain('cases');
  });

  it('passo com falha grava o resultado e sai com 1', async () => {
    const code = await evaluate({
      recipeId: EXAMPLE_RECIPE_ID,
      env: REAL,
      dir,
      resolve: () => ({ ok: true, model: scriptedModel(['não é JSON']).model }),
    });

    expect(code).toBe(EXIT_INVALID);
    const written = await readFile(path.join(dir, EXAMPLE_RECIPE_ID, RESULT_FILE), 'utf8');
    expect(written).toContain('provider_unavailable');
  });

  it('a receita de exemplo está no registro', () => {
    expect(getRecipe(EXAMPLE_RECIPE_ID).ok).toBe(true);
  });
});
