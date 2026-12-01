import { Writable } from 'node:stream';
import {
  EXAMPLE_RECIPE_ID,
  RunRecipeResponseSchema,
  SUMMARY_MAX_LENGTH,
} from '@orakel/generator-contract';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_ADJUST_SUMMARY, FIXTURE_RECIPE_OUTPUTS, FIXTURE_USAGE } from '../llm/fixture.ts';
import { resolveModel, singleModel, type ResolvedModel } from '../llm/model.ts';
import { exampleRecipe } from '../recipes/example.ts';
import {
  PRECEDENCE_NOTE,
  PRESERVE_SUMMARY_NOTE,
  buildAdjustPrompt,
  buildRecipePrompt,
} from '../recipes/prompt.ts';
import { RUN_PROVIDER_TIMEOUT_MS, runRecipe } from './run-recipe.ts';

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

beforeEach(() => {
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('runRecipe', () => {
  it('em fixture, devolve sempre a mesma saída da receita, sem chamada de rede', async () => {
    const first = await runRecipe(singleModel(resolveModel('fixture')), GENERATE);
    const second = await runRecipe(singleModel(resolveModel('fixture')), GENERATE);

    expect(first).toEqual({
      ok: true,
      value: {
        output: FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID],
        recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
        model: 'fixture',
        usage: FIXTURE_USAGE,
        summary: '',
      },
    });
    expect(second).toEqual(first);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('pede ao modelo o pedido montado pela receita e a saída no formato dela', async () => {
    const doGenerate = vi.fn<DoGenerate>(() =>
      Promise.resolve(answer(JSON.stringify({ text: 'Um site de receitas veganas.' }))),
    );
    const extraInstructions = 'Cite o tempo de preparo.';

    const result = await runRecipe(singleModel(anthropicLike(doGenerate)), {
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
      recipeId === EXAMPLE_RECIPE_ID ? byRecipe : fixture,
    );

    const result = await runRecipe({ default: fixture, forRecipe }, GENERATE);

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

    const result = await runRecipe(
      { default: anthropicLike(doGenerate), forRecipe: () => fixture },
      GENERATE,
    );

    expect(doGenerate).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, value: { model: 'fixture' } });
  });

  it('com seção exigida vazia, devolve as seções que faltam sem chamar o modelo', async () => {
    const doGenerate = vi.fn<DoGenerate>();

    const result = await runRecipe(singleModel(anthropicLike(doGenerate)), {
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
    const result = await runRecipe(singleModel(anthropicLike(doGenerate)), body);
    expect(result).toMatchObject({ ok: false, code: 'bad_request' });
    expect(doGenerate).not.toHaveBeenCalled();
  });

  it.each([
    ['texto que não é JSON', 'Claro! Aqui está o texto.'],
    ['JSON fora do schema da receita', JSON.stringify({ titulo: 'x' })],
  ])('%s vira erro do contrato, sem a saída inválida na resposta nem no log', async (_, text) => {
    const { logger, output } = captureLogger();
    const result = await runRecipe(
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

      const result = await runRecipe(singleModel(anthropicLike(doGenerate)), GENERATE, { logger });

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

    const result = await runRecipe(singleModel(anthropicLike(doGenerate)), GENERATE, {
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
    await expect(runRecipe(singleModel(model), GENERATE)).rejects.toThrow('quebrou');
  });

  describe('modo ajuste', () => {
    it('em fixture, devolve sempre a mesma proposta e o mesmo resumo, sem chamada de rede', async () => {
      const first = await runRecipe(singleModel(resolveModel('fixture')), ADJUST);
      const second = await runRecipe(singleModel(resolveModel('fixture')), ADJUST);

      expect(first).toEqual({
        ok: true,
        value: {
          output: FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID],
          recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
          model: 'fixture',
          usage: FIXTURE_USAGE,
          summary: FIXTURE_ADJUST_SUMMARY,
        },
      });
      expect(second).toEqual(first);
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

      const result = await runRecipe(singleModel(anthropicLike(doGenerate)), body);

      expect(result).toEqual({
        ok: true,
        value: {
          output: { text: 'Um site de receitas veganas para a gente.' },
          recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
          model: 'anthropic:claude-haiku-5-5-20261001',
          usage: { inputTokens: 30, outputTokens: 12 },
          summary: 'Trocado "você" por "a gente".',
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

      const first = await runRecipe(model, ADJUST);
      if (!first.ok) throw new Error('primeiro ajuste falhou');
      const secondBody = {
        ...ADJUST,
        currentOutput: first.value.output,
        comment: 'Encurte para uma frase.',
        summary: first.value.summary,
      };
      const second = await runRecipe(model, secondBody);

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

      const result = await runRecipe(singleModel(anthropicLike(doGenerate)), {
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

        const result = await runRecipe(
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
});
