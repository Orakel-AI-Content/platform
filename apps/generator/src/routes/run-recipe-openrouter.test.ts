// Executar receita com o OpenRouter (platform#1257): o modelo de verdade do `resolveModel`, com a
// API do provedor simulada por um `fetch` falso, sem rede. Cobre cada receita do registro que não
// lê a web, na geração e no ajuste, o registro da execução e as falhas do provedor.
import { Writable } from 'node:stream';
import { PROFILE_SECTION_IDS } from '@orakel/generator-contract';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_ADJUST_SUMMARY, FIXTURE_RECIPE_OUTPUTS } from '../llm/fixture.ts';
import { resolveModel, resolveModels, settingsModels, type ModelSet } from '../llm/model.ts';
import { ADJUST_OUTPUT_SUFFIX } from '../recipes/recipe.ts';
import { RECIPES } from '../recipes/registry.ts';
import { memoryExecutionLog, type MemoryExecutionLog } from '../testing/memory-executions.ts';
import { memorySettingsStore } from '../testing/memory-settings.ts';
import { runRecipe, type RunRecipeOptions } from './run-recipe.ts';

const KEY = 'sk-or-chave-do-openrouter-que-nunca-pode-vazar';
const MODEL = 'openrouter:fornecedor/modelo-x';
/** O modelo que o provedor diz ter respondido: o OpenRouter devolve o nome resolvido. */
const ANSWERED = 'fornecedor/modelo-x-20261201';
const USAGE = { inputTokens: 321, outputTokens: 123 };
const PROVIDER_MESSAGE = 'mensagem-interna-do-provedor';

const PROFILE = Object.fromEntries(
  PROFILE_SECTION_IDS.map((id) => [id, `Conteúdo da seção ${id}.`]),
);
const SOURCE = { siteId: 'jardim' };
const WITHOUT_WEB = RECIPES.filter((recipe) => recipe.readsWeb !== true);

type ProviderRequest = {
  url: string;
  authorization: string | null;
  model: unknown;
  name: string | undefined;
};

/** O que a API falsa responde a cada chamada: a resposta HTTP, ou nunca (até o prazo). */
type Reply = (request: ProviderRequest) => Response | 'hang';

/** Resposta de sucesso do OpenRouter com o texto dado. */
function completion(content: string, model = ANSWERED): Response {
  return Response.json({
    id: 'gen-1',
    object: 'chat.completion',
    created: 1,
    model,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: {
      prompt_tokens: USAGE.inputTokens,
      completion_tokens: USAGE.outputTokens,
      total_tokens: USAGE.inputTokens + USAGE.outputTokens,
    },
  });
}

/** A saída fixa da receita nomeada, como o provedor a devolveria; no ajuste, com o resumo. */
function recipeAnswer(name: string | undefined): string {
  const adjust = name?.endsWith(ADJUST_OUTPUT_SUFFIX) === true;
  const recipeId = adjust ? name.slice(0, -ADJUST_OUTPUT_SUFFIX.length) : (name ?? '');
  const output = FIXTURE_RECIPE_OUTPUTS[recipeId];
  return JSON.stringify(adjust ? { output, summary: FIXTURE_ADJUST_SUMMARY } : output);
}

let requests: ProviderRequest[];
let reply: Reply;
let log: MemoryExecutionLog;

beforeEach(() => {
  requests = [];
  reply = (request) => completion(recipeAnswer(request.name));
  log = memoryExecutionLog();
  const api: typeof fetch = (input, init) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      model?: unknown;
      response_format?: { json_schema?: { name?: string } };
    };
    const request = {
      url: input instanceof Request ? input.url : String(input),
      authorization: new Headers(init?.headers).get('authorization'),
      model: body.model,
      name: body.response_format?.json_schema?.name,
    };
    requests.push(request);
    const response = reply(request);
    if (response !== 'hang') return Promise.resolve(response);
    return new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(init.signal?.reason as Error);
      });
    });
  };
  vi.stubGlobal('fetch', api);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Os modelos em vigor com o OpenRouter salvo na configuração, sobre uma instalação em fixture. */
function openRouterInForce(defaultModel = MODEL): ModelSet {
  return settingsModels(
    memorySettingsStore({
      provider: 'openrouter',
      defaultModel,
      recipeModels: {},
      savedBy: 'admin@orakel.test',
      savedAt: new Date('2026-12-08T12:00:00Z'),
    }),
    resolveModels('fixture', {}),
    (id) => resolveModel(id, { openrouter: KEY }),
  );
}

/** O pedido de uma receita qualquer do registro, com tudo o que ela pode exigir. */
function bodyFor(recipe: (typeof RECIPES)[number], mode: 'generate' | 'adjust') {
  const output = FIXTURE_RECIPE_OUTPUTS[recipe.id];
  const base = {
    recipeId: recipe.id,
    profile: PROFILE,
    source: SOURCE,
    ...(recipe.batch === undefined ? {} : { quantity: recipe.batch.count(output) }),
  };
  return mode === 'generate'
    ? { mode, ...base }
    : { mode, ...base, currentOutput: output, comment: 'Deixe mais direto.', summary: '' };
}

const OPTIONS: RunRecipeOptions = {
  readPublished: () => Promise.resolve({ contents: [{ kind: 'article', title: 'Já publicado' }] }),
};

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

describe('runRecipe com o OpenRouter em vigor', () => {
  it('o registro tem receita que não lê a web', () => {
    expect(WITHOUT_WEB.length).toBeGreaterThan(0);
  });

  describe.each(WITHOUT_WEB.map((recipe) => [recipe.id, recipe] as const))('%s', (_, recipe) => {
    it.each(['generate', 'adjust'] as const)(
      '%s: devolve a saída no formato da receita e registra modelo, tokens e custo desconhecido',
      async (mode) => {
        const result = await runRecipe(openRouterInForce(), log, bodyFor(recipe, mode), OPTIONS);

        if (!result.ok) throw new Error(`falhou: ${result.code}: ${result.message}`);
        expect(recipe.outputSchema.safeParse(result.value.output).success).toBe(true);
        expect(result.value.output).toEqual(FIXTURE_RECIPE_OUTPUTS[recipe.id]);
        expect(result.value.summary).toBe(mode === 'adjust' ? FIXTURE_ADJUST_SUMMARY : '');
        expect(result.value.recipe).toEqual({ id: recipe.id, version: recipe.version });
        expect(result.value.model).toBe(`openrouter:${ANSWERED}`);
        expect(result.value.usage).toEqual(USAGE);

        // Uma chamada só, ao OpenRouter, com a chave recebida e o modelo como o provedor o chama.
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          url: 'https://openrouter.ai/api/v1/chat/completions',
          authorization: `Bearer ${KEY}`,
          model: 'fornecedor/modelo-x',
        });

        expect(log.rows).toHaveLength(1);
        expect(log.rows[0]?.open.model).toBe(MODEL);
        expect(log.rows[0]?.close).toMatchObject({
          outcome: 'succeeded',
          model: `openrouter:${ANSWERED}`,
          usage: USAGE,
          // Sem preço cadastrado: desconhecido, que não é zero.
          costUsd: null,
        });
        expect(JSON.stringify([result, log.rows])).not.toContain(KEY);
      },
    );
  });

  it('identificador com barra e segundo dois-pontos chega ao provedor e é gravado inteiro', async () => {
    const id = 'openrouter:fornecedor/modelo-x.1:variante';
    reply = (request) => completion(recipeAnswer(request.name), 'fornecedor/modelo-x.1:variante');
    const [recipe] = WITHOUT_WEB;
    if (recipe === undefined) throw new Error('registro sem receita');

    const result = await runRecipe(
      openRouterInForce(id),
      log,
      bodyFor(recipe, 'generate'),
      OPTIONS,
    );

    expect(requests[0]?.model).toBe('fornecedor/modelo-x.1:variante');
    expect(result.ok && result.value.model).toBe(id);
    expect(log.rows[0]?.open.model).toBe(id);
    expect(log.rows[0]?.close?.model).toBe(id);
  });

  it('salvar o OpenRouter vale na geração seguinte, sem reiniciar o motor', async () => {
    const store = memorySettingsStore();
    const models = settingsModels(store, resolveModels('fixture', {}), (id) =>
      resolveModel(id, { openrouter: KEY }),
    );
    const [recipe] = WITHOUT_WEB;
    if (recipe === undefined) throw new Error('registro sem receita');
    const body = bodyFor(recipe, 'generate');

    const before = await runRecipe(models, log, body, OPTIONS);
    expect(before.ok && before.value.model).toBe('fixture');
    expect(requests).toHaveLength(0);

    await store.save({
      provider: 'openrouter',
      defaultModel: MODEL,
      recipeModels: {},
      savedBy: 'admin@orakel.test',
      savedAt: new Date('2026-12-08T12:00:00Z'),
    });
    const after = await runRecipe(models, log, body, OPTIONS);
    expect(after.ok && after.value.model).toBe(`openrouter:${ANSWERED}`);
    expect(requests).toHaveLength(1);
  });

  describe('falhas do provedor: o mesmo erro do contrato, sem a mensagem dele', () => {
    const [recipe] = WITHOUT_WEB;
    if (recipe === undefined) throw new Error('registro sem receita');
    const body = bodyFor(recipe, 'generate');

    /** Roda e confere que nada do provedor nem a chave vazam para a resposta, o log e o registro. */
    async function failing(options: RunRecipeOptions = {}) {
      const { logger, output } = captureLogger();
      const result = await runRecipe(openRouterInForce(), log, body, {
        ...OPTIONS,
        ...options,
        logger,
      });
      const written = [JSON.stringify(result), output(), JSON.stringify(log.rows)].join('\n');
      expect(written).not.toContain(PROVIDER_MESSAGE);
      expect(written).not.toContain(KEY);
      // Uma tentativa só (maxRetries: 0).
      expect(requests).toHaveLength(1);
      return result;
    }

    it.each([401, 429, 500])(
      'recusa com %i: provider_unavailable, numa tentativa só',
      async (status) => {
        reply = () =>
          Response.json({ error: { code: status, message: PROVIDER_MESSAGE } }, { status });

        expect(await failing()).toEqual({
          ok: false,
          code: 'provider_unavailable',
          message: `O provedor recusou a chamada (${String(status)})`,
        });
        expect(log.rows[0]?.close).toMatchObject({
          outcome: 'failed',
          reason: 'provider_error',
          model: MODEL,
          usage: null,
          costUsd: null,
        });
      },
    );

    it('sem resposta no prazo: provider_unavailable', async () => {
      reply = () => 'hang';

      expect(await failing({ timeoutMs: 20 })).toEqual({
        ok: false,
        code: 'provider_unavailable',
        message: 'O provedor não respondeu em 0.02 s',
      });
      expect(log.rows[0]?.close).toMatchObject({
        outcome: 'failed',
        reason: 'provider_timeout',
        model: MODEL,
      });
    });

    it.each([
      ['texto que não é JSON', PROVIDER_MESSAGE],
      ['JSON fora do formato da receita', JSON.stringify({ [PROVIDER_MESSAGE]: true })],
    ])(
      'saída fora do formato (%s): provider_unavailable, com os tokens e sem custo',
      async (_, content) => {
        reply = () => completion(content);

        expect(await failing()).toEqual({
          ok: false,
          code: 'provider_unavailable',
          message: 'O modelo devolveu uma saída fora do formato da receita',
        });
        expect(log.rows[0]?.close).toMatchObject({
          outcome: 'failed',
          reason: 'invalid_output',
          model: MODEL,
          usage: USAGE,
          costUsd: null,
        });
      },
    );
  });
});
