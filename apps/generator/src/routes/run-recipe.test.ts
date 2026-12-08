import { Writable } from 'node:stream';
import {
  BRIEF_MAX_LENGTH,
  BRIEF_SUGGESTIONS_RECIPE_ID,
  BriefSuggestionsRecipeOutputSchema,
  EXAMPLE_RECIPE_ID,
  EXISTING_TOPICS_MAX_COUNT,
  EXISTING_TOPICS_MAX_TOTAL_LENGTH,
  EXTRA_INSTRUCTIONS_MAX_LENGTH,
  PROFILE_SECTION_IDS,
  PROFILE_SECTION_MAX_LENGTH,
  PROPOSED_PROFILE_SECTION_IDS,
  REQUEST_MAX_LENGTH,
  RunRecipeRequestSchema,
  RunRecipeResponseSchema,
  SITE_PROFILE_RECIPE_ID,
  SUMMARY_MAX_LENGTH,
} from '@orakel/generator-contract';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_ADJUST_SUMMARY, FIXTURE_RECIPE_OUTPUTS, FIXTURE_USAGE } from '../llm/fixture.ts';
import {
  resolveModel,
  settingsModels,
  singleModel,
  type ModelSet,
  type ResolvedModel,
} from '../llm/model.ts';
import { memorySettingsStore } from '../testing/memory-settings.ts';
import { FIXTURE_PAGE, fixtureSearch } from '../llm/search.ts';
import { briefSuggestionsRecipe } from '../recipes/brief-suggestions.ts';
import { exampleRecipe } from '../recipes/example.ts';
import {
  EXISTING_TOPICS_LABEL,
  PRECEDENCE_NOTE,
  PRESERVE_SUMMARY_NOTE,
  PUBLISHED_TITLES_LABEL,
  REQUEST_LABEL,
  buildAdjustPrompt,
  buildRecipePrompt,
} from '../recipes/prompt.ts';
import { siteProfileRecipe } from '../recipes/site-profile.ts';
import { memoryExecutionLog, type MemoryExecutionLog } from '../testing/memory-executions.ts';
import type { ReadSnapshot } from '@orakel/content-client/v1';
import type { ReadPublished } from '../backoffice/published.ts';
import { TITLES_RECIPE_ID, titlesRecipe } from '../testing/titles-recipe.ts';
import {
  PUBLISHED_READ_TIMEOUT_MS,
  RUN_MAX_BODY_BYTES,
  RUN_PROVIDER_TIMEOUT_MS,
  runRecipe,
  type RunRecipeOptions,
} from './run-recipe.ts';

vi.mock('../recipes/registry.ts', async (importOriginal) => {
  const { withTitlesRecipe } = await import('../testing/titles-recipe.ts');
  return withTitlesRecipe(await importOriginal());
});

const API_KEY = 'sk-ant-chave-que-nunca-pode-vazar';
/** GENERATOR_RUN_TIMEOUT_MS de apps/backoffice/src/domain/generator/client.ts (app não importa app). */
const GENERATOR_RUN_CLIENT_TIMEOUT_MS = 90_000;

const PROFILE = {
  theme_audience: 'Receitas veganas rápidas para quem trabalha fora.',
  editorial_style: 'Direto, acolhedor, sem jargão.',
};
const GENERATE = { mode: 'generate', recipeId: EXAMPLE_RECIPE_ID, profile: PROFILE };
const ADJUST = {
  mode: 'adjust',
  recipeId: EXAMPLE_RECIPE_ID,
  profile: PROFILE,
  currentOutput: { text: 'Um site de receitas veganas para você.' },
  comment: 'Fale "a gente" em vez de "você".',
  summary: '',
};

type DoGenerate = MockLanguageModelV4['doGenerate'];
type GenerateResult = Awaited<ReturnType<Extract<DoGenerate, (...args: never[]) => unknown>>>;

function answer(text: string): GenerateResult {
  return {
    content: [{ type: 'text', text }],
    finishReason: { unified: 'stop', raw: undefined },
    usage: {
      inputTokens: { total: 30, noCache: 30, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 12, text: 12, reasoning: undefined },
    },
    response: { modelId: 'claude-haiku-5-5-20261001' },
    warnings: [],
  };
}

function anthropicLike(doGenerate: DoGenerate): ResolvedModel {
  return {
    id: 'anthropic:claude-haiku-5-5',
    provider: 'anthropic',
    languageModel: new MockLanguageModelV4({
      provider: 'anthropic.messages',
      modelId: 'claude-haiku-5-5',
      doGenerate,
    }),
  };
}

/** Logger que guarda tudo o que escreve, para conferir o que não pode aparecer. */
function captureLogger() {
  let output = '';
  const stream = new Writable({
    write(chunk: Buffer, _, done) {
      output += chunk.toString();
      done();
    },
  });
  return { logger: pino({ level: 'trace' }, stream), output: () => output };
}

const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));

let log: MemoryExecutionLog;

/** runRecipe com o registro em memória do teste. */
function run(models: ModelSet, body: unknown, options?: RunRecipeOptions) {
  return runRecipe(models, log, body, options);
}

beforeEach(() => {
  log = memoryExecutionLog();
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('runRecipe', () => {
  describe('modelo em vigor indisponível', () => {
    const SAVED = {
      provider: 'anthropic' as const,
      defaultModel: 'anthropic:claude-sonnet-5-5',
      recipeModels: {},
      savedBy: 'admin@orakel.test',
      savedAt: new Date('2026-12-08T12:00:00Z'),
    };
    const UNAVAILABLE = {
      ok: false,
      code: 'internal',
      message: 'Não foi possível ler a configuração do provedor de IA',
    };

    it('configuração ilegível: internal, sem chamar o provedor nem abrir execução', async () => {
      const doGenerate = vi.fn<DoGenerate>();
      const installation = singleModel(anthropicLike(doGenerate));
      const store = { read: () => Promise.reject(new Error('connect ECONNREFUSED')) };
      const models = settingsModels(store, installation, () => anthropicLike(doGenerate));

      const result = await run(models, GENERATE);

      expect(result).toEqual(UNAVAILABLE);
      expect(doGenerate).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(log.rows).toHaveLength(0);
    });

    it('modelo salvo que o motor não sabe chamar: o mesmo erro, sem a chave na resposta nem no log', async () => {
      const doGenerate = vi.fn<DoGenerate>();
      const { logger, output } = captureLogger();
      // Os três provedores do contrato já têm implementação: o resolvedor simula um id salvo que o
      // motor não sabe chamar, com a chave presente, e o resolveModel o recusa como não suportado.
      const models = settingsModels(
        memorySettingsStore({
          ...SAVED,
          provider: 'openrouter',
          defaultModel: 'openrouter:fornecedor/modelo-x',
        }),
        singleModel(anthropicLike(doGenerate)),
        () => resolveModel('gemini:modelo-x', { openrouter: API_KEY }),
      );

      const result = await run(models, GENERATE, { logger });

      expect(result).toEqual(UNAVAILABLE);
      expect(doGenerate).not.toHaveBeenCalled();
      expect(log.rows).toHaveLength(0);
      expect(JSON.stringify(result)).not.toContain(API_KEY);
      expect(output()).not.toContain(API_KEY);
      expect(output()).toContain('modelo em vigor indisponível');
    });
  });

  describe('provedor em vigor sem chave (platform#1256)', () => {
    const KEYS = {
      anthropic: 'sk-ant-chave-da-anthropic-que-nunca-pode-vazar',
      openai: 'sk-chave-da-openai-que-nunca-pode-vazar',
      openrouter: 'sk-or-chave-do-openrouter-que-nunca-pode-vazar',
    };
    const CASES = [
      ['anthropic', 'anthropic:claude-sonnet-5-5'],
      ['openai', 'openai:gpt-x'],
      ['openrouter', 'openrouter:fornecedor/modelo-x'],
    ] as const;

    describe.each(CASES)('%s', (provider, modelId) => {
      it.each([
        ['generate', GENERATE],
        ['adjust', ADJUST],
      ])(
        '%s: erro que nomeia o provedor, execução falha sem custo e nenhuma chamada',
        async (_, body) => {
          const doGenerate = vi.fn<DoGenerate>();
          const { logger, output } = captureLogger();
          // Os outros provedores têm chave; só o que está em vigor ficou sem.
          const keys = { ...KEYS, [provider]: undefined };
          const models = settingsModels(
            memorySettingsStore({
              provider,
              defaultModel: modelId,
              recipeModels: {},
              savedBy: 'admin@orakel.test',
              savedAt: new Date('2026-12-08T12:00:00Z'),
            }),
            singleModel(anthropicLike(doGenerate)),
            (id) => resolveModel(id, keys),
          );

          const result = await run(models, body, { logger });

          expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
          expect(result.ok ? '' : result.message).toContain(provider);
          expect(doGenerate).not.toHaveBeenCalled();
          expect(fetchSpy).not.toHaveBeenCalled();
          expect(log.rows).toHaveLength(1);
          expect(log.rows[0]?.open.model).toBe(modelId);
          expect(log.rows[0]?.close).toMatchObject({
            outcome: 'failed',
            reason: 'provider_key_missing',
            model: modelId,
            usage: null,
            costUsd: null,
          });
          // Nenhum valor de chave na resposta, no log nem no que iria para o banco.
          const written = [JSON.stringify(result), output(), JSON.stringify(log.rows)].join('\n');
          for (const key of Object.values(KEYS)) expect(written).not.toContain(key);
        },
      );
    });

    it('a geração seguinte funciona quando a chave volta, sem reiniciar o motor', async () => {
      const doGenerate = vi.fn<DoGenerate>(() =>
        Promise.resolve(answer(JSON.stringify({ text: 'Um site de receitas veganas.' }))),
      );
      const keys: { anthropic?: string } = {};
      const models = settingsModels(
        memorySettingsStore({
          provider: 'anthropic',
          defaultModel: 'anthropic:claude-sonnet-5-5',
          recipeModels: {},
          savedBy: 'admin@orakel.test',
          savedAt: new Date('2026-12-08T12:00:00Z'),
        }),
        singleModel(anthropicLike(doGenerate)),
        (id) => {
          resolveModel(id, keys);
          return anthropicLike(doGenerate);
        },
      );

      expect(await run(models, GENERATE)).toMatchObject({
        ok: false,
        code: 'provider_unavailable',
      });
      keys.anthropic = KEYS.anthropic;
      expect(await run(models, GENERATE)).toMatchObject({ ok: true });
      expect(log.rows.map((row) => row.close?.outcome)).toEqual(['failed', 'succeeded']);
    });
  });

  it('em fixture, devolve sempre a mesma saída da receita, sem chamada de rede', async () => {
    const first = await run(singleModel(resolveModel('fixture')), GENERATE);
    const second = await run(singleModel(resolveModel('fixture')), GENERATE);

    expect(first).toEqual({
      ok: true,
      value: {
        output: FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID],
        recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
        model: 'fixture',
        usage: FIXTURE_USAGE,
        summary: '',
        runId: '1',
      },
    });
    expect(second).toEqual({ ...first, value: { ...(first.ok && first.value), runId: '2' } });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('pede ao modelo o pedido montado pela receita e a saída no formato dela', async () => {
    const doGenerate = vi.fn<DoGenerate>(() =>
      Promise.resolve(answer(JSON.stringify({ text: 'Um site de receitas veganas.' }))),
    );
    const extraInstructions = 'Cite o tempo de preparo.';

    const result = await run(singleModel(anthropicLike(doGenerate)), {
      ...GENERATE,
      extraInstructions,
    });

    expect(result).toEqual({
      ok: true,
      value: {
        output: { text: 'Um site de receitas veganas.' },
        recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
        model: 'anthropic:claude-haiku-5-5-20261001',
        usage: { inputTokens: 30, outputTokens: 12 },
        summary: '',
        runId: '1',
      },
    });
    if (result.ok) expect(RunRecipeResponseSchema.safeParse(result.value).success).toBe(true);
    expect(doGenerate).toHaveBeenCalledTimes(1);
    const options = doGenerate.mock.calls[0]?.[0];
    const { system, prompt } = buildRecipePrompt(exampleRecipe, PROFILE, extraInstructions);
    expect(options?.prompt).toEqual([
      { role: 'system', content: system },
      { role: 'user', content: [{ type: 'text', text: prompt }] },
    ]);
    expect(options?.responseFormat).toMatchObject({ type: 'json', name: EXAMPLE_RECIPE_ID });
  });

  it('usa o modelo da receita, não o padrão, e o informa na resposta', async () => {
    const doGenerate = vi.fn<DoGenerate>(() =>
      Promise.resolve(answer(JSON.stringify({ text: 'Um site de receitas veganas.' }))),
    );
    const fixture = resolveModel('fixture');
    const byRecipe = anthropicLike(doGenerate);
    const forRecipe = vi.fn((recipeId: string) =>
      Promise.resolve(recipeId === EXAMPLE_RECIPE_ID ? byRecipe : fixture),
    );

    const result = await run({ default: fixture, forRecipe }, GENERATE);

    expect(forRecipe).toHaveBeenCalledWith(EXAMPLE_RECIPE_ID);
    expect(doGenerate).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      value: { model: 'anthropic:claude-haiku-5-5-20261001' },
    });
  });

  it('com o padrão na Anthropic e a receita em fixture, não chama o provedor', async () => {
    const doGenerate = vi.fn<DoGenerate>();
    const fixture = resolveModel('fixture');

    const result = await run(
      { default: anthropicLike(doGenerate), forRecipe: () => Promise.resolve(fixture) },
      GENERATE,
    );

    expect(doGenerate).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, value: { model: 'fixture' } });
  });

  it('com a busca nas opções (só a avaliação a passa), devolve as páginas consultadas', async () => {
    const fixture = resolveModel('fixture');
    const generate = await run(singleModel(fixture), GENERATE, { search: fixtureSearch() });
    const adjust = await run(singleModel(fixture), ADJUST, { search: fixtureSearch() });

    const pages = [{ url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title }];
    expect(generate).toMatchObject({ ok: true, pages, searches: 0 });
    expect(adjust).toMatchObject({ ok: true, pages, searches: 0 });
  });

  it('sem a busca nas opções (a rota), a chamada não leva ferramenta nem devolve páginas', async () => {
    const doGenerate = vi.fn<DoGenerate>(() =>
      Promise.resolve({
        content: [{ type: 'text', text: JSON.stringify({ text: 'ok' }) }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      }),
    );

    const result = await run(singleModel(anthropicLike(doGenerate)), GENERATE);

    expect(doGenerate.mock.calls[0]?.[0].tools ?? []).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result).not.toHaveProperty('pages');
    expect(result).not.toHaveProperty('searches');
  });

  it('com seção exigida vazia, devolve as seções que faltam sem chamar o modelo', async () => {
    const doGenerate = vi.fn<DoGenerate>();

    const result = await run(singleModel(anthropicLike(doGenerate)), {
      ...GENERATE,
      profile: { theme_audience: '   ', seo: 'palavras-chave' },
    });

    expect(result).toMatchObject({
      ok: false,
      code: 'missing_profile_sections',
      missingSections: ['theme_audience', 'editorial_style'],
    });
    expect(doGenerate).not.toHaveBeenCalled();
  });

  it.each([
    ['receita desconhecida', { ...GENERATE, recipeId: 'nao-existe' }],
    ['corpo vazio', undefined],
    ['sem modo', { recipeId: EXAMPLE_RECIPE_ID, profile: PROFILE }],
    ['seção desconhecida', { ...GENERATE, profile: { ...PROFILE, outra: 'x' } }],
    ['ajuste sem comentário', { ...ADJUST, comment: '  ' }],
    ['ajuste sem resumo', { ...ADJUST, summary: undefined }],
    ['ajuste com resumo acima do teto', { ...ADJUST, summary: 'a'.repeat(SUMMARY_MAX_LENGTH + 1) }],
    [
      'ajuste com proposta fora do formato da receita',
      { ...ADJUST, currentOutput: { titulo: 'x' } },
    ],
    ['ajuste sem proposta', { ...ADJUST, currentOutput: undefined }],
  ])('%s vira bad_request sem chamar o modelo', async (_, body) => {
    const doGenerate = vi.fn<DoGenerate>();
    const result = await run(singleModel(anthropicLike(doGenerate)), body);
    expect(result).toMatchObject({ ok: false, code: 'bad_request' });
    expect(doGenerate).not.toHaveBeenCalled();
  });

  it.each([
    ['texto que não é JSON', 'Claro! Aqui está o texto.'],
    ['JSON fora do schema da receita', JSON.stringify({ titulo: 'x' })],
  ])('%s vira erro do contrato, sem a saída inválida na resposta nem no log', async (_, text) => {
    const { logger, output } = captureLogger();
    const result = await run(
      singleModel(anthropicLike(() => Promise.resolve(answer(text)))),
      GENERATE,
      { logger },
    );

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(JSON.stringify(result)).not.toContain(text);
    expect(output()).not.toContain(text);
  });

  it.each([
    ['chave inválida', 401],
    ['limite', 429],
    ['provedor fora do ar', 529],
  ])(
    '%s vira provider_unavailable numa tentativa só, sem a chave nem a mensagem do provedor',
    async (_, statusCode) => {
      const providerMessage = `falha com x-api-key ${API_KEY}`;
      const doGenerate = vi.fn<DoGenerate>(() =>
        Promise.reject(
          new APICallError({
            message: providerMessage,
            url: 'https://api.anthropic.com/v1/messages',
            requestBodyValues: { apiKey: API_KEY },
            statusCode,
            responseBody: `{"error":"${API_KEY}"}`,
            isRetryable: true,
          }),
        ),
      );
      const { logger, output } = captureLogger();

      const result = await run(singleModel(anthropicLike(doGenerate)), GENERATE, { logger });

      expect(result).toEqual({
        ok: false,
        code: 'provider_unavailable',
        message: `O provedor recusou a chamada (${String(statusCode)})`,
      });
      expect(doGenerate).toHaveBeenCalledTimes(1);
      for (const secret of [API_KEY, providerMessage]) {
        expect(JSON.stringify(result)).not.toContain(secret);
        expect(output()).not.toContain(secret);
      }
      expect(output()).toContain(String(statusCode));
    },
  );

  it('prazo esgotado vira provider_unavailable numa tentativa só', async () => {
    const doGenerate = vi.fn<DoGenerate>(
      ({ abortSignal }) =>
        new Promise<never>((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason as Error));
        }),
    );
    const started = Date.now();

    const result = await run(singleModel(anthropicLike(doGenerate)), GENERATE, {
      timeoutMs: 50,
    });

    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(doGenerate).toHaveBeenCalledTimes(1);
  });

  it('o prazo do provedor fica abaixo do prazo do cliente do Backoffice', () => {
    expect(RUN_PROVIDER_TIMEOUT_MS).toBeLessThan(GENERATOR_RUN_CLIENT_TIMEOUT_MS);
  });

  it('erro desconhecido sobe para o servidor responder internal', async () => {
    const model = anthropicLike(() => Promise.reject(new TypeError('quebrou')));
    await expect(run(singleModel(model), GENERATE)).rejects.toThrow('quebrou');
  });

  describe('modo ajuste', () => {
    it('em fixture, devolve sempre a mesma proposta e o mesmo resumo, sem chamada de rede', async () => {
      const first = await run(singleModel(resolveModel('fixture')), ADJUST);
      const second = await run(singleModel(resolveModel('fixture')), ADJUST);

      expect(first).toEqual({
        ok: true,
        value: {
          output: FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID],
          recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
          model: 'fixture',
          usage: FIXTURE_USAGE,
          summary: FIXTURE_ADJUST_SUMMARY,
          runId: '1',
        },
      });
      expect(second).toEqual({ ...first, value: { ...(first.ok && first.value), runId: '2' } });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('devolve a nova proposta e o resumo, com o pedido do ajuste e a mesma precedência da geração', async () => {
      const doGenerate = vi.fn<DoGenerate>(() =>
        Promise.resolve(
          answer(
            JSON.stringify({
              output: { text: 'Um site de receitas veganas para a gente.' },
              summary: 'Trocado "você" por "a gente".',
            }),
          ),
        ),
      );
      const extraInstructions = 'Cite o tempo de preparo.';
      const body = { ...ADJUST, extraInstructions };

      const result = await run(singleModel(anthropicLike(doGenerate)), body);

      expect(result).toEqual({
        ok: true,
        value: {
          output: { text: 'Um site de receitas veganas para a gente.' },
          recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
          model: 'anthropic:claude-haiku-5-5-20261001',
          usage: { inputTokens: 30, outputTokens: 12 },
          summary: 'Trocado "você" por "a gente".',
          runId: '1',
        },
      });
      if (result.ok) expect(RunRecipeResponseSchema.safeParse(result.value).success).toBe(true);
      expect(doGenerate).toHaveBeenCalledTimes(1);
      const options = doGenerate.mock.calls[0]?.[0];
      const { system, prompt } = buildAdjustPrompt(exampleRecipe, body);
      expect(options?.prompt).toEqual([
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text: prompt }] },
      ]);
      expect(system).toBe(buildRecipePrompt(exampleRecipe, PROFILE, extraInstructions).system);
      for (const part of [
        PROFILE.theme_audience,
        PROFILE.editorial_style,
        `${PRECEDENCE_NOTE}\n\n${extraInstructions}`,
        'Um site de receitas veganas para você.',
        ADJUST.comment,
      ]) {
        expect(prompt).toContain(part);
      }
      expect(options?.responseFormat).toMatchObject({
        type: 'json',
        name: `${EXAMPLE_RECIPE_ID}_adjust`,
      });
    });

    it('no segundo ajuste, o pedido leva o resumo do primeiro e a instrução de preservá-lo', async () => {
      const replies = [
        {
          output: { text: 'Primeira versão para a gente.' },
          summary: 'Trocado "você" por "a gente".',
        },
        {
          output: { text: 'Versão curta para a gente.' },
          summary: 'Trocado "você" por "a gente". Encurtado para uma frase.',
        },
      ];
      const doGenerate = vi.fn<DoGenerate>();
      for (const reply of replies) doGenerate.mockResolvedValueOnce(answer(JSON.stringify(reply)));
      const model = singleModel(anthropicLike(doGenerate));

      const first = await run(model, ADJUST);
      if (!first.ok) throw new Error('primeiro ajuste falhou');
      const secondBody = {
        ...ADJUST,
        currentOutput: first.value.output,
        comment: 'Encurte para uma frase.',
        summary: first.value.summary,
      };
      const second = await run(model, secondBody);

      const { prompt } = buildAdjustPrompt(exampleRecipe, secondBody);
      expect(doGenerate.mock.calls[1]?.[0].prompt).toContainEqual({
        role: 'user',
        content: [{ type: 'text', text: prompt }],
      });
      expect(prompt).toContain(`${PRESERVE_SUMMARY_NOTE}\n\n${replies[0]?.summary ?? ''}`);
      expect(prompt).toContain('Primeira versão para a gente.');
      expect(second).toMatchObject({ ok: true, value: { summary: replies[1]?.summary } });
    });

    it('com seção exigida vazia, devolve as seções que faltam sem chamar o modelo', async () => {
      const doGenerate = vi.fn<DoGenerate>();

      const result = await run(singleModel(anthropicLike(doGenerate)), {
        ...ADJUST,
        profile: { theme_audience: PROFILE.theme_audience },
      });

      expect(result).toMatchObject({
        ok: false,
        code: 'missing_profile_sections',
        missingSections: ['editorial_style'],
      });
      expect(doGenerate).not.toHaveBeenCalled();
    });

    it.each([
      [
        'resumo acima do teto do contrato',
        { output: { text: 'ok' }, summary: `RESUMO-LONGO-${'a'.repeat(SUMMARY_MAX_LENGTH)}` },
      ],
      ['resumo vazio', { output: { text: 'PROPOSTA-SEM-RESUMO' }, summary: '' }],
      ['proposta fora do formato da receita', { output: { titulo: 'x' }, summary: 'RESUMO-X' }],
      ['só a proposta, sem o envelope do ajuste', { text: 'PROPOSTA-SOLTA' }],
    ])(
      '%s vira erro do contrato, sem a saída inválida na resposta nem no log',
      async (_, reply) => {
        const text = JSON.stringify(reply);
        const { logger, output } = captureLogger();

        const result = await run(
          singleModel(anthropicLike(() => Promise.resolve(answer(text)))),
          ADJUST,
          { logger },
        );

        expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
        expect(JSON.stringify(result)).not.toContain(text);
        expect(output()).not.toContain('RESUMO-');
        expect(output()).not.toContain('PROPOSTA-');
      },
    );
  });

  describe('receita do perfil do site', () => {
    const request =
      'Um site de receitas veganas rápidas para quem trabalha fora e cozinha à noite.';
    const GENERATE_PROFILE = {
      mode: 'generate',
      recipeId: SITE_PROFILE_RECIPE_ID,
      profile: {},
      request,
    };

    it('em fixture, com perfil vazio, devolve as cinco seções, sem a ficha, com receita e versão', async () => {
      const result = await run(singleModel(resolveModel('fixture')), GENERATE_PROFILE);

      expect(result).toMatchObject({
        ok: true,
        value: {
          recipe: { id: SITE_PROFILE_RECIPE_ID, version: siteProfileRecipe.version },
          summary: '',
        },
      });
      const output = result.ok ? (result.value.output as Record<string, string>) : {};
      expect(Object.keys(output).sort()).toEqual([...PROPOSED_PROFILE_SECTION_IDS].sort());
      expect(output).not.toHaveProperty('fact_sheet');
      expect(log.rows[0]?.open.inputs).toEqual({ mode: 'generate', profile: {}, request });
      expect(log.rows[0]?.open.prompt).toEqual(
        buildRecipePrompt(siteProfileRecipe, {}, undefined, undefined, request),
      );
      expect(log.rows[0]?.open.prompt.prompt).toBe(`# ${REQUEST_LABEL}\n${request}`);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('no ajuste, devolve as cinco seções e o resumo atualizado, com o pedido no prompt', async () => {
      const adjust = {
        ...GENERATE_PROFILE,
        mode: 'adjust',
        currentOutput: FIXTURE_RECIPE_OUTPUTS[SITE_PROFILE_RECIPE_ID],
        comment: 'Deixe o tom mais informal.',
        summary: '',
      };
      const result = await run(singleModel(resolveModel('fixture')), adjust);

      expect(result).toMatchObject({
        ok: true,
        value: {
          output: FIXTURE_RECIPE_OUTPUTS[SITE_PROFILE_RECIPE_ID],
          recipe: { id: SITE_PROFILE_RECIPE_ID, version: siteProfileRecipe.version },
          summary: FIXTURE_ADJUST_SUMMARY,
        },
      });
      expect(log.rows[0]?.open.inputs).toMatchObject({ mode: 'adjust', request });
      expect(log.rows[0]?.open.prompt).toEqual(buildAdjustPrompt(siteProfileRecipe, adjust));
      expect(log.rows[0]?.open.prompt.prompt).toContain(`# ${REQUEST_LABEL}\n${request}`);
    });

    it('recusa como fora do formato a proposta atual que traz a ficha de fatos', async () => {
      const result = await run(singleModel(resolveModel('fixture')), {
        ...GENERATE_PROFILE,
        mode: 'adjust',
        currentOutput: {
          ...(FIXTURE_RECIPE_OUTPUTS[SITE_PROFILE_RECIPE_ID] as object),
          fact_sheet: 'Responsável: Fulano.',
        },
        comment: 'Mais curto.',
        summary: '',
      });
      expect(result).toMatchObject({ ok: false, code: 'bad_request' });
      expect(log.rows).toEqual([]);
    });
  });

  describe('registro da execução', () => {
    const START = new Date('2026-12-01T10:00:00.000Z');
    const END = new Date('2026-12-01T10:00:01.500Z');
    /** Relógio que devolve o início e, depois, o fim. */
    function clock() {
      const times = [START, END];
      return () => times.shift() ?? END;
    }
    const answered = () =>
      vi.fn<DoGenerate>(() =>
        Promise.resolve(answer(JSON.stringify({ text: 'Um site de receitas veganas.' }))),
      );
    // anthropic:claude-haiku-5-5: US$ 0,10 e 0,50 por milhão (src/pricing.ts); 30 e 12 tokens.
    const COST = (30 * 0.1 + 12 * 0.5) / 1_000_000;
    const SOURCE = { siteId: 'exemplo-a', contentId: 7 };

    it('numa geração, abre antes do LLM e fecha com modelo, tokens, custo e duração', async () => {
      const doGenerate = vi.fn<DoGenerate>(() => {
        // Na hora da chamada, a execução já está aberta e ainda sem desfecho.
        expect(log.rows).toHaveLength(1);
        expect(log.rows[0]?.close).toBeUndefined();
        return Promise.resolve(answer(JSON.stringify({ text: 'Um site de receitas veganas.' })));
      });
      const extraInstructions = 'Cite o tempo de preparo.';

      const result = await run(
        singleModel(anthropicLike(doGenerate)),
        { ...GENERATE, extraInstructions, source: SOURCE },
        { now: clock() },
      );

      expect(result).toMatchObject({ ok: true, value: { runId: '1' } });
      expect(log.rows).toEqual([
        {
          id: '1',
          open: {
            source: SOURCE,
            recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
            inputs: { mode: 'generate', profile: PROFILE, extraInstructions },
            prompt: buildRecipePrompt(exampleRecipe, PROFILE, extraInstructions),
            model: 'anthropic:claude-haiku-5-5',
            startedAt: START,
          },
          close: {
            outcome: 'succeeded',
            model: 'anthropic:claude-haiku-5-5-20261001',
            usage: { inputTokens: 30, outputTokens: 12 },
            costUsd: COST,
            finishedAt: END,
          },
        },
      ]);
    });

    it('o material de consulta vai ao pedido e às entradas, na geração e no ajuste', async () => {
      const references = ['Página lida na web.'];
      await run(singleModel(resolveModel('fixture')), { ...GENERATE, references });
      const adjust = { ...ADJUST, references };
      await run(singleModel(resolveModel('fixture')), adjust);

      expect(log.rows[0]?.open.inputs).toEqual({ mode: 'generate', profile: PROFILE, references });
      expect(log.rows[0]?.open.prompt).toEqual(
        buildRecipePrompt(exampleRecipe, PROFILE, undefined, references),
      );
      expect(log.rows[0]?.open.prompt.prompt).toContain(references[0]);
      expect(log.rows[1]?.open.inputs).toMatchObject({ mode: 'adjust', references });
      expect(log.rows[1]?.open.prompt).toEqual(buildAdjustPrompt(exampleRecipe, adjust));
      expect(log.rows[1]?.open.prompt.prompt).toContain(references[0]);
    });

    it('num ajuste, as entradas têm a proposta atual, o comentário e o resumo', async () => {
      const body = { ...ADJUST, summary: 'Encurtado.' };
      await run(singleModel(resolveModel('fixture')), body);

      expect(log.rows[0]?.open.inputs).toEqual({
        mode: 'adjust',
        profile: PROFILE,
        currentOutput: ADJUST.currentOutput,
        comment: ADJUST.comment,
        summary: 'Encurtado.',
      });
      expect(log.rows[0]?.open.prompt).toEqual(buildAdjustPrompt(exampleRecipe, body));
      expect(log.rows[0]?.close).toMatchObject({ outcome: 'succeeded', model: 'fixture' });
    });

    it('sem origem no pedido, a execução fica sem site', async () => {
      await run(singleModel(resolveModel('fixture')), GENERATE);
      expect(log.rows[0]?.open.source).toBeUndefined();
    });

    it('em fixture, o custo é zero, conhecido', async () => {
      await run(singleModel(resolveModel('fixture')), GENERATE);
      expect(log.rows[0]?.close).toMatchObject({ usage: FIXTURE_USAGE, costUsd: 0 });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('modelo fora da tabela de preços: custo desconhecido (nulo), não zero', async () => {
      const model = { ...anthropicLike(answered()), id: 'anthropic:claude-sem-preco' };
      await run(singleModel(model), GENERATE);
      expect(log.rows[0]?.close).toMatchObject({
        outcome: 'succeeded',
        usage: { inputTokens: 30, outputTokens: 12 },
        costUsd: null,
      });
    });

    it('provedor recusa: falha com motivo, e uso e custo desconhecidos', async () => {
      const doGenerate = vi.fn<DoGenerate>(() =>
        Promise.reject(
          new APICallError({
            message: `falha com x-api-key ${API_KEY}`,
            url: 'https://api.anthropic.com/v1/messages',
            requestBodyValues: { apiKey: API_KEY },
            statusCode: 529,
            isRetryable: true,
          }),
        ),
      );
      await run(singleModel(anthropicLike(doGenerate)), GENERATE, { now: clock() });
      expect(log.rows[0]?.close).toEqual({
        outcome: 'failed',
        reason: 'provider_error',
        model: 'anthropic:claude-haiku-5-5',
        usage: null,
        costUsd: null,
        finishedAt: END,
      });
      // Nem a chave nem a mensagem do provedor chegam ao registro.
      expect(JSON.stringify(log.rows)).not.toContain(API_KEY);
    });

    it('prazo esgotado: falha provider_timeout', async () => {
      const doGenerate = vi.fn<DoGenerate>(
        ({ abortSignal }) =>
          new Promise<never>((_, reject) => {
            abortSignal?.addEventListener('abort', () => reject(abortSignal.reason as Error));
          }),
      );
      await run(singleModel(anthropicLike(doGenerate)), GENERATE, { timeoutMs: 20 });
      expect(log.rows[0]?.close).toMatchObject({ outcome: 'failed', reason: 'provider_timeout' });
    });

    it('saída fora do formato: falha com o custo dos tokens já consumidos', async () => {
      const text = 'SAIDA-INVALIDA sem JSON';
      await run(singleModel(anthropicLike(() => Promise.resolve(answer(text)))), GENERATE);
      expect(log.rows[0]?.close).toMatchObject({
        outcome: 'failed',
        reason: 'invalid_output',
        usage: { inputTokens: 30, outputTokens: 12 },
        costUsd: COST,
      });
      expect(JSON.stringify(log.rows)).not.toContain('SAIDA-INVALIDA');
    });

    it('erro desconhecido: fecha como falha internal e sobe o erro', async () => {
      const model = anthropicLike(() => Promise.reject(new TypeError('quebrou')));
      await expect(run(singleModel(model), GENERATE)).rejects.toThrow('quebrou');
      expect(log.rows[0]?.close).toMatchObject({ outcome: 'failed', reason: 'internal' });
    });

    it('registro que não abre (banco fora): internal, sem chamar o LLM', async () => {
      const doGenerate = answered();
      const { logger, output } = captureLogger();
      log.failOpen();

      const result = await run(singleModel(anthropicLike(doGenerate)), GENERATE, { logger });

      expect(result).toEqual({
        ok: false,
        code: 'internal',
        message: 'Não foi possível registrar a execução',
      });
      expect(doGenerate).not.toHaveBeenCalled();
      expect(log.rows).toEqual([]);
      expect(output()).toContain('falha ao abrir o registro da execução');
    });

    it('registro que não fecha: a saída já paga é devolvida, com o id, e o erro vai ao log', async () => {
      const { logger, output } = captureLogger();
      log.failClose();

      const result = await run(singleModel(anthropicLike(answered())), GENERATE, { logger });

      expect(result).toMatchObject({ ok: true, value: { runId: '1' } });
      expect(log.rows[0]?.close).toBeUndefined();
      expect(output()).toContain('falha ao fechar o registro da execução');
    });

    it.each([
      ['corpo fora do contrato', { ...GENERATE, recipeId: 'nao-existe' }],
      ['seção exigida ausente', { ...GENERATE, profile: { seo: 'x' } }],
    ])('%s não abre execução', async (_, body) => {
      await run(singleModel(anthropicLike(answered())), body);
      expect(log.rows).toEqual([]);
    });
  });

  describe('títulos publicados', () => {
    const SOURCE = { siteId: 'jardim' };
    const TITLES_GENERATE = {
      mode: 'generate',
      recipeId: TITLES_RECIPE_ID,
      profile: PROFILE,
      source: SOURCE,
    };
    /** Snapshot com o que não pode ir ao modelo além dos títulos dos artigos. */
    const SNAPSHOT = {
      contents: [
        {
          kind: 'article',
          title: 'Tofu crocante em 15 minutos',
          description: 'DESCRICAO-QUE-NAO-VAI',
          slug: 'tofu-crocante',
        },
        { kind: 'page', title: 'Sobre nós', slug: 'sobre' },
        { kind: 'article', title: 'Marmita vegana da semana', slug: 'marmita' },
      ],
    };
    const reader = () =>
      vi.fn<ReadPublished>(() => Promise.resolve(SNAPSHOT as unknown as ReadSnapshot));
    const answered = () =>
      vi.fn<DoGenerate>(() => Promise.resolve(answer(JSON.stringify({ text: 'ok' }))));

    it('leva ao pedido só os títulos dos artigos do site de origem, no prompt, nunca no system', async () => {
      const doGenerate = answered();
      const readPublished = reader();

      const result = await run(singleModel(anthropicLike(doGenerate)), TITLES_GENERATE, {
        readPublished,
      });

      expect(result).toMatchObject({ ok: true, value: { output: { text: 'ok' } } });
      expect(readPublished).toHaveBeenCalledTimes(1);
      expect(readPublished.mock.calls[0]?.[0]).toBe('jardim');
      expect(readPublished.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
      const titles = ['Tofu crocante em 15 minutos', 'Marmita vegana da semana'];
      const { system, prompt } = buildRecipePrompt(
        titlesRecipe,
        PROFILE,
        undefined,
        undefined,
        undefined,
        titles,
      );
      expect(doGenerate.mock.calls[0]?.[0].prompt).toEqual([
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text: prompt }] },
      ]);
      expect(prompt).toContain(`# ${PUBLISHED_TITLES_LABEL}`);
      for (const title of titles) {
        expect(prompt).toContain(`- ${title}`);
        expect(system).not.toContain(title);
      }
      expect(prompt).not.toContain('Sobre nós');
      expect(prompt).not.toContain('DESCRICAO-QUE-NAO-VAI');
      expect(prompt).not.toContain('tofu-crocante');
      // Os títulos não entram nas entradas gravadas da execução.
      expect(JSON.stringify(log.rows[0]?.open.inputs)).not.toContain('Tofu');
    });

    it('no ajuste, leva os mesmos títulos', async () => {
      const doGenerate = vi.fn<DoGenerate>(() =>
        Promise.resolve(answer(JSON.stringify({ output: { text: 'ok' }, summary: 'resumo' }))),
      );
      const adjust = {
        ...TITLES_GENERATE,
        mode: 'adjust',
        currentOutput: { text: 'antes' },
        comment: 'Mais curto.',
        summary: '',
      };

      const result = await run(singleModel(anthropicLike(doGenerate)), adjust, {
        readPublished: reader(),
      });

      expect(result).toMatchObject({ ok: true, value: { summary: 'resumo' } });
      const { prompt } = buildAdjustPrompt(titlesRecipe, {
        ...adjust,
        publishedTitles: ['Tofu crocante em 15 minutos', 'Marmita vegana da semana'],
      });
      expect(doGenerate.mock.calls[0]?.[0].prompt[1]).toEqual({
        role: 'user',
        content: [{ type: 'text', text: prompt }],
      });
    });

    it('receita que não declara não chama o leitor do publicado', async () => {
      const readPublished = reader();

      const result = await run(
        singleModel(resolveModel('fixture')),
        { ...GENERATE, source: SOURCE },
        { readPublished },
      );

      expect(result.ok).toBe(true);
      expect(readPublished).not.toHaveBeenCalled();
      expect(log.rows[0]?.open.prompt.prompt).not.toContain(PUBLISHED_TITLES_LABEL);
    });

    it('sem source, bad_request sem ler o publicado nem chamar o LLM', async () => {
      const doGenerate = answered();
      const readPublished = reader();
      const withoutSource = { ...TITLES_GENERATE, source: undefined };

      const result = await run(singleModel(anthropicLike(doGenerate)), withoutSource, {
        readPublished,
      });

      expect(result).toMatchObject({ ok: false, code: 'bad_request' });
      expect(readPublished).not.toHaveBeenCalled();
      expect(doGenerate).not.toHaveBeenCalled();
      expect(log.rows).toEqual([]);
    });

    it('leitura que falha: internal, sem chamar o LLM e sem abrir execução', async () => {
      const doGenerate = answered();
      const { logger, output } = captureLogger();
      const readPublished = vi.fn(() =>
        Promise.reject(new Error('Leitura do publicado do site jardim falhou: http_status')),
      );

      const result = await run(singleModel(anthropicLike(doGenerate)), TITLES_GENERATE, {
        readPublished,
        logger,
      });

      expect(result).toEqual({
        ok: false,
        code: 'internal',
        message: 'Não foi possível ler o publicado do site',
      });
      expect(doGenerate).not.toHaveBeenCalled();
      expect(log.rows).toEqual([]);
      expect(output()).toContain('leitura do publicado falhou');
    });

    it('leitura que passa do prazo: internal, sem chamar o LLM', async () => {
      const doGenerate = answered();
      const readPublished = vi.fn<ReadPublished>(
        (_, signal) =>
          new Promise<never>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(new Error('prazo da leitura esgotado'));
            });
          }),
      );

      const result = await run(singleModel(anthropicLike(doGenerate)), TITLES_GENERATE, {
        readPublished,
        publishedTimeoutMs: 5,
      });

      expect(result).toMatchObject({ ok: false, code: 'internal' });
      expect(doGenerate).not.toHaveBeenCalled();
      expect(log.rows).toEqual([]);
    });

    it('sem leitor configurado, internal sem chamar o LLM', async () => {
      const doGenerate = answered();

      const result = await run(singleModel(anthropicLike(doGenerate)), TITLES_GENERATE);

      expect(result).toMatchObject({ ok: false, code: 'internal' });
      expect(doGenerate).not.toHaveBeenCalled();
    });

    it('leitura e provedor somados ficam abaixo do prazo do cliente do Backoffice', () => {
      expect(PUBLISHED_READ_TIMEOUT_MS + RUN_PROVIDER_TIMEOUT_MS).toBeLessThan(
        GENERATOR_RUN_CLIENT_TIMEOUT_MS,
      );
    });
  });
});

describe('receita de sugestões de pauta', () => {
  const PROFILE_SUGGESTIONS = { ...PROFILE, seo: 'Tofu, marmita, receitas em 30 minutos.' };
  const SUGGEST = {
    mode: 'generate',
    recipeId: BRIEF_SUGGESTIONS_RECIPE_ID,
    profile: PROFILE_SUGGESTIONS,
    source: { siteId: 'jardim' },
    quantity: 3,
    existingTopics: ['Feijoada vegana de panela de pressão'],
    request: 'Pautas para o inverno.',
  };
  const SNAPSHOT = { contents: [{ kind: 'article', title: 'Tofu crocante em 15 minutos' }] };
  const readPublished = () =>
    vi.fn<ReadPublished>(() => Promise.resolve(SNAPSHOT as unknown as ReadSnapshot));
  const topics = (count: number) =>
    Array.from({ length: count }, (_, index) => `Tema ${String(index + 1)}`);
  const answering = (count: number) =>
    vi.fn<DoGenerate>(() => Promise.resolve(answer(JSON.stringify({ topics: topics(count) }))));

  it.each([1, 3, 20])(
    'em fixture, devolve exatamente %i temas, no formato do contrato',
    async (quantity) => {
      const result = await run(
        singleModel(resolveModel('fixture')),
        { ...SUGGEST, quantity },
        { readPublished: readPublished() },
      );

      expect(result).toMatchObject({
        ok: true,
        value: { recipe: { id: BRIEF_SUGGESTIONS_RECIPE_ID, version: 1 } },
      });
      const output = BriefSuggestionsRecipeOutputSchema.parse(result.ok && result.value.output);
      expect(output.topics).toHaveLength(quantity);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it.each([0, 21])('quantidade %i: bad_request sem abrir execução', async (quantity) => {
    const doGenerate = answering(3);
    const result = await run(
      singleModel(anthropicLike(doGenerate)),
      { ...SUGGEST, quantity },
      { readPublished: readPublished() },
    );
    expect(result).toMatchObject({ ok: false, code: 'bad_request' });
    expect(doGenerate).not.toHaveBeenCalled();
    expect(log.rows).toHaveLength(0);
  });

  it('sem quantidade: bad_request sem ler o publicado, abrir execução nem chamar o LLM', async () => {
    const doGenerate = answering(3);
    const reader = readPublished();
    const withoutQuantity: Partial<typeof SUGGEST> = { ...SUGGEST };
    delete withoutQuantity.quantity;

    const result = await run(singleModel(anthropicLike(doGenerate)), withoutQuantity, {
      readPublished: reader,
    });

    expect(result).toEqual({
      ok: false,
      code: 'bad_request',
      message: 'A receita propõe um lote e o pedido não diz a quantidade',
    });
    expect(reader).not.toHaveBeenCalled();
    expect(doGenerate).not.toHaveBeenCalled();
    expect(log.rows).toHaveLength(0);
  });

  it('leva ao LLM os temas existentes e os títulos como o que não repetir, e a orientação como pedido', async () => {
    const doGenerate = answering(3);

    await run(singleModel(anthropicLike(doGenerate)), SUGGEST, {
      readPublished: readPublished(),
    });

    const { system, prompt } = buildRecipePrompt(
      briefSuggestionsRecipe,
      PROFILE_SUGGESTIONS,
      undefined,
      undefined,
      'Pautas para o inverno.',
      ['Tofu crocante em 15 minutos'],
      { quantity: 3, existingTopics: ['Feijoada vegana de panela de pressão'] },
    );
    expect(doGenerate.mock.calls[0]?.[0].prompt).toEqual([
      { role: 'system', content: system },
      { role: 'user', content: [{ type: 'text', text: prompt }] },
    ]);
    expect(prompt).toContain(`# ${PUBLISHED_TITLES_LABEL}`);
    expect(prompt).toContain('- Tofu crocante em 15 minutos');
    expect(prompt).toContain(`# ${EXISTING_TOPICS_LABEL}`);
    expect(prompt).toContain('- Feijoada vegana de panela de pressão');
    expect(prompt).toContain(`# ${REQUEST_LABEL}\nPautas para o inverno.`);
    expect(system).toContain('Não repita nem reformule');
  });

  it.each([
    [{ seo: '' }, ['seo']],
    [{ theme_audience: '  ' }, ['theme_audience']],
    [{ theme_audience: '', seo: '' }, ['theme_audience', 'seo']],
  ])('perfil com %o: missing_profile_sections %o', async (override, missing) => {
    const doGenerate = answering(3);
    const result = await run(
      singleModel(anthropicLike(doGenerate)),
      { ...SUGGEST, profile: { ...PROFILE_SUGGESTIONS, ...override } },
      { readPublished: readPublished() },
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'missing_profile_sections',
      missingSections: missing,
    });
    expect(doGenerate).not.toHaveBeenCalled();
  });

  it('modelo com temas a mais: a resposta traz só os primeiros, na quantidade pedida', async () => {
    const result = await run(singleModel(anthropicLike(answering(5))), SUGGEST, {
      readPublished: readPublished(),
    });
    expect(result).toMatchObject({ ok: true, value: { output: { topics: topics(3) } } });
  });

  it('modelo com temas a menos: provider_unavailable e execução falha por saída inválida', async () => {
    const result = await run(singleModel(anthropicLike(answering(2))), SUGGEST, {
      readPublished: readPublished(),
    });
    expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(log.rows[0]?.close).toMatchObject({ outcome: 'failed', reason: 'invalid_output' });
  });

  it('no ajuste, a nova proposta também sai com exatamente a quantidade', async () => {
    const doGenerate = vi.fn<DoGenerate>(() =>
      Promise.resolve(answer(JSON.stringify({ output: { topics: topics(4) }, summary: 'r' }))),
    );
    const adjust = {
      ...SUGGEST,
      mode: 'adjust',
      currentOutput: { topics: topics(3) },
      comment: 'Mais curtos.',
      summary: '',
    };
    const result = await run(singleModel(anthropicLike(doGenerate)), adjust, {
      readPublished: readPublished(),
    });
    expect(result).toMatchObject({ ok: true, value: { output: { topics: topics(3) } } });
  });

  it('as entradas da execução guardam a quantidade e os temas, sem os títulos', async () => {
    await run(singleModel(anthropicLike(answering(3))), SUGGEST, {
      readPublished: readPublished(),
    });
    expect(log.rows[0]?.open.inputs).toMatchObject({
      quantity: 3,
      existingTopics: ['Feijoada vegana de panela de pressão'],
    });
    expect(JSON.stringify(log.rows[0]?.open.inputs)).not.toContain('crocante');
  });

  it('outra receita ignora a quantidade e os temas: mesmo pedido e mesma saída', async () => {
    const plain = vi.fn<DoGenerate>(() =>
      Promise.resolve(answer(JSON.stringify({ text: 'Um site.' }))),
    );
    const extra = vi.fn<DoGenerate>(() =>
      Promise.resolve(answer(JSON.stringify({ text: 'Um site.' }))),
    );
    const before = await run(singleModel(anthropicLike(plain)), GENERATE);
    const after = await run(singleModel(anthropicLike(extra)), {
      ...GENERATE,
      quantity: 2,
      existingTopics: ['Feijoada'],
    });
    expect(after).toMatchObject({ ok: true, value: { output: { text: 'Um site.' } } });
    expect(before.ok && before.value.output).toEqual(after.ok && after.value.output);
    expect(extra.mock.calls[0]?.[0].prompt).toEqual(plain.mock.calls[0]?.[0].prompt);
  });

  it('um pedido com os temas existentes no teto cabe no teto do corpo, em UTF-8', () => {
    // Caractere de 3 bytes em UTF-8 e 1 unidade no tamanho da string: o pior caso por caractere.
    const wide = (length: number) => '中'.repeat(length);
    const size = EXISTING_TOPICS_MAX_TOTAL_LENGTH / EXISTING_TOPICS_MAX_COUNT;
    expect(size).toBeLessThanOrEqual(BRIEF_MAX_LENGTH);
    const body = {
      ...SUGGEST,
      profile: Object.fromEntries(
        PROFILE_SECTION_IDS.map((id) => [id, wide(PROFILE_SECTION_MAX_LENGTH)]),
      ),
      extraInstructions: wide(EXTRA_INSTRUCTIONS_MAX_LENGTH),
      request: wide(REQUEST_MAX_LENGTH),
      existingTopics: Array.from({ length: EXISTING_TOPICS_MAX_COUNT }, () => wide(size)),
    };
    expect(RunRecipeRequestSchema.safeParse(body).success).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(RUN_MAX_BODY_BYTES);
  });
});
