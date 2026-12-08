// Executar receita com a OpenAI (platform#1258): o modelo é o real do `resolveModel`, e a API do
// provedor é simulada no `fetch` global, sem rede. O simulado responde no formato da API
// Responses com a saída fixa da receita (a mesma do modo fixture), escolhida pelo nome da saída
// que o pedido leva.
import {
  BRIEF_SUGGESTIONS_RECIPE_ID,
  PROFILE_SECTION_IDS,
  RunRecipeResponseSchema,
} from '@orakel/generator-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODEL_CATALOG } from '../llm/catalog.ts';
import { FIXTURE_ADJUST_SUMMARY, FIXTURE_RECIPE_OUTPUTS } from '../llm/fixture.ts';
import { resolveModel, settingsModels, singleModel, type ProviderKeys } from '../llm/model.ts';
import { PRICING } from '../pricing.ts';
import { ADJUST_OUTPUT_SUFFIX } from '../recipes/recipe.ts';
import { RECIPES } from '../recipes/registry.ts';
import { memoryExecutionLog, type MemoryExecutionLog } from '../testing/memory-executions.ts';
import { memorySettingsStore } from '../testing/memory-settings.ts';
import { runRecipe, type RunRecipeOptions } from './run-recipe.ts';

const API_KEY = 'sk-chave-da-openai-que-nunca-pode-vazar';
const PROVIDER_MESSAGE = 'mensagem-interna-do-provedor';
const [MODEL_ID, OTHER_MODEL_ID] = MODEL_CATALOG.openai;
/** O provedor responde com o id datado do modelo, não com o apelido pedido. */
const ANSWERED = `${MODEL_ID.slice('openai:'.length)}-2026-11-01`;
const USAGE = { input_tokens: 30, output_tokens: 12, total_tokens: 42 };
/** O custo dos 30 tokens de entrada e dos 12 de saída, pelo preço de tabela do modelo pedido. */
const COST_USD = (30 * PRICING[MODEL_ID].input + 12 * PRICING[MODEL_ID].output) / 1_000_000;

/** Perfil com todas as seções: serve a qualquer receita do registro. */
const PROFILE = Object.fromEntries(
  PROFILE_SECTION_IDS.map((id) => [id, `Seção ${id} do perfil de teste.`]),
);

/** Receitas que não leem a web: as que esta Task gera com a OpenAI. */
const OFFLINE_RECIPES = RECIPES.filter((recipe) => recipe.readsWeb !== true);

type Sent = { url: string; headers: Headers; body: Record<string, unknown> };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Resposta da API Responses com um texto só. */
function completed(text: string, model = ANSWERED): Response {
  return json(200, {
    id: 'resp_teste',
    object: 'response',
    created_at: 1_796_000_000,
    status: 'completed',
    model,
    output: [
      {
        type: 'message',
        id: 'msg_teste',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: USAGE,
  });
}

/** O nome da saída estruturada que o pedido leva: o id da receita, com o sufixo no ajuste. */
function outputNameOf(body: Record<string, unknown>): string {
  const text = body['text'] as { format?: { name?: string } } | undefined;
  return text?.format?.name ?? '';
}

/** A saída fixa da receita pedida, no formato do modo (com resumo, no ajuste). */
function recipeAnswer(body: Record<string, unknown>): Response {
  const name = outputNameOf(body);
  if (!name.endsWith(ADJUST_OUTPUT_SUFFIX)) {
    return completed(JSON.stringify(FIXTURE_RECIPE_OUTPUTS[name]));
  }
  const output = FIXTURE_RECIPE_OUTPUTS[name.slice(0, -ADJUST_OUTPUT_SUFFIX.length)];
  return completed(JSON.stringify({ output, summary: FIXTURE_ADJUST_SUMMARY }));
}

let sent: Sent[];
let respond: (request: Sent, signal: AbortSignal | undefined) => Response | Promise<Response>;
let log: MemoryExecutionLog;

beforeEach(() => {
  sent = [];
  respond = (request) => recipeAnswer(request.body);
  log = memoryExecutionLog();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const request: Sent = {
        url: input instanceof Request ? input.url : String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >,
      };
      sent.push(request);
      return respond(request, init?.signal ?? undefined);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const openai = (keys: ProviderKeys = { openai: API_KEY }) => resolveModel(MODEL_ID, keys);

function run(body: unknown, options?: RunRecipeOptions) {
  return runRecipe(singleModel(openai()), log, body, {
    readPublished: () => Promise.resolve({ contents: [] }),
    ...options,
  });
}

/** O pedido mínimo que a rota aceita para a receita. */
function generateBody(recipeId: string) {
  return {
    mode: 'generate',
    recipeId,
    profile: PROFILE,
    ...(recipeId === BRIEF_SUGGESTIONS_RECIPE_ID
      ? { source: { siteId: 'site-de-teste' }, quantity: 3 }
      : {}),
  };
}

describe('runRecipe com a OpenAI', () => {
  it('há receita que não lê a web para gerar', () => {
    expect(OFFLINE_RECIPES.length).toBeGreaterThan(0);
  });

  describe.each(OFFLINE_RECIPES.map((recipe) => [recipe.id, recipe] as const))(
    'receita %s',
    (recipeId, recipe) => {
      it('generate: devolve a saída no formato da receita', async () => {
        const result = await run(generateBody(recipeId));

        if (!result.ok) throw new Error(`esperava a saída: ${result.message}`);
        expect(RunRecipeResponseSchema.parse(result.value)).toEqual(result.value);
        expect(recipe.outputSchema.safeParse(result.value.output).success).toBe(true);
        expect(result.value.model).toBe(`openai:${ANSWERED}`);
        expect(result.value.usage).toEqual({ inputTokens: 30, outputTokens: 12 });
        expect(sent).toHaveLength(1);
      });

      it('adjust: devolve a proposta ajustada e o resumo', async () => {
        const result = await run({
          ...generateBody(recipeId),
          mode: 'adjust',
          currentOutput: FIXTURE_RECIPE_OUTPUTS[recipeId],
          comment: 'Deixe mais direto.',
          summary: '',
        });

        if (!result.ok) throw new Error(`esperava a saída: ${result.message}`);
        expect(recipe.outputSchema.safeParse(result.value.output).success).toBe(true);
        expect(result.value.summary).toBe(FIXTURE_ADJUST_SUMMARY);
        expect(result.value.model).toBe(`openai:${ANSWERED}`);
        expect(outputNameOf(sent[0]?.body ?? {})).toBe(`${recipeId}${ADJUST_OUTPUT_SUFFIX}`);
      });
    },
  );

  it('chama a API da OpenAI com a chave recebida, o modelo pedido e o schema sem modo estrito', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-chave-do-processo');

    await run(generateBody(OFFLINE_RECIPES[0]?.id ?? ''));

    const [request] = sent;
    expect(request?.url).toBe('https://api.openai.com/v1/responses');
    expect(request?.headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(request?.body['model']).toBe(MODEL_ID.slice('openai:'.length));
    expect(request?.body['text']).toMatchObject({ format: { type: 'json_schema', strict: false } });
  });

  it('registra a execução com o modelo que respondeu, os tokens do provedor e o custo da tabela', async () => {
    const result = await run(generateBody(OFFLINE_RECIPES[0]?.id ?? ''));

    expect(result.ok).toBe(true);
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]?.open.model).toBe(MODEL_ID);
    expect(log.rows[0]?.close).toMatchObject({
      outcome: 'succeeded',
      model: `openai:${ANSWERED}`,
      usage: { inputTokens: 30, outputTokens: 12 },
      costUsd: COST_USD,
    });
  });

  it('a OpenAI salva com um modelo do catálogo vale na geração seguinte, sem reiniciar o motor', async () => {
    const store = memorySettingsStore(null);
    const models = settingsModels(store, singleModel(resolveModel('fixture')), (id) =>
      resolveModel(id, { openai: API_KEY }),
    );
    const body = generateBody(OFFLINE_RECIPES[0]?.id ?? '');
    respond = (request) => recipeAnswer(request.body);

    const before = await runRecipe(models, log, body);
    await store.save({
      provider: 'openai',
      defaultModel: OTHER_MODEL_ID,
      recipeModels: {},
      savedBy: 'admin@orakel.test',
      savedAt: new Date('2026-12-08T12:00:00Z'),
    });
    const after = await runRecipe(models, log, body);

    expect(before.ok && before.value.model).toBe('fixture');
    expect(after.ok && after.value.model).toBe(`openai:${ANSWERED}`);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body['model']).toBe(OTHER_MODEL_ID.slice('openai:'.length));
    expect(log.rows[1]?.open.model).toBe(OTHER_MODEL_ID);
  });

  describe('falhas do provedor viram o erro do contrato, sem a mensagem dele', () => {
    const body = generateBody(OFFLINE_RECIPES[0]?.id ?? '');

    it.each([[401], [429], [500]])(
      'recusa (%i): provider_unavailable com o status, uma tentativa só',
      async (status) => {
        respond = () =>
          json(status, { error: { message: PROVIDER_MESSAGE, type: 'erro', code: 'codigo' } });

        const result = await run(body);

        expect(result).toEqual({
          ok: false,
          code: 'provider_unavailable',
          message: `O provedor recusou a chamada (${String(status)})`,
        });
        // maxRetries: 0 — nem o 429 nem o 500 são repetidos.
        expect(sent).toHaveLength(1);
        expect(log.rows[0]?.close).toMatchObject({ outcome: 'failed', reason: 'provider_error' });
        const written = [JSON.stringify(result), JSON.stringify(log.rows)].join('\n');
        expect(written).not.toContain(PROVIDER_MESSAGE);
        expect(written).not.toContain(API_KEY);
      },
    );

    it('sem resposta no prazo: provider_unavailable', async () => {
      respond = (_, signal) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(signal.reason instanceof Error ? signal.reason : new Error('abortado'));
          });
        });

      const result = await run(body, { timeoutMs: 20 });

      expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
      expect(result.ok ? '' : result.message).toContain('não respondeu');
      expect(log.rows[0]?.close).toMatchObject({ outcome: 'failed', reason: 'provider_timeout' });
    });

    it.each([
      ['texto que não é JSON', 'texto-secreto-fora-do-formato'],
      ['JSON fora do schema', JSON.stringify({ campo: 'texto-secreto-fora-do-formato' })],
    ])(
      'saída fora do formato (%s): provider_unavailable, com os tokens cobrados',
      async (_, text) => {
        respond = () => completed(text);

        const result = await run(body);

        expect(result).toEqual({
          ok: false,
          code: 'provider_unavailable',
          message: 'O modelo devolveu uma saída fora do formato da receita',
        });
        expect(log.rows[0]?.close).toMatchObject({
          outcome: 'failed',
          reason: 'invalid_output',
          usage: { inputTokens: 30, outputTokens: 12 },
          costUsd: COST_USD,
        });
        expect(JSON.stringify([result, log.rows[0]?.close])).not.toContain('texto-secreto');
      },
    );
  });
});
