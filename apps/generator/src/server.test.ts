import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  EXAMPLE_RECIPE_ID,
  SITE_PROFILE_RECIPE_ID,
  ErrorResponseSchema,
  HealthSchema,
  MissingSectionsErrorSchema,
  PROFILE_SECTION_IDS,
  RegenerateImageResponseSchema,
  RunRecipeResponseSchema,
  TestCallResponseSchema,
} from '@orakel/generator-contract';
import type { ReportFailure } from '@orakel/monitoring/sentry';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createImageUploader } from './backoffice/media-uploads.ts';
import { createDb } from './db/client.ts';
import {
  FIXTURE_ADJUST_SUMMARY,
  FIXTURE_RECIPE_OUTPUTS,
  FIXTURE_USAGE,
  fixtureText,
} from './llm/fixture.ts';
import { fixtureImageModel } from './llm/image-fixture.ts';
import { singleImageModel } from './llm/image.ts';
import {
  resolveModel,
  settingsModels,
  singleModel,
  type ModelSet,
  type ResolvedModel,
} from './llm/model.ts';
import pg from 'pg';
import { exampleRecipe } from './recipes/example.ts';
import { PRODUCE_MAX_BODY_BYTES } from './routes/productions.ts';
import { REGENERATE_IMAGE_PATH } from './routes/regenerate-image.ts';
import { RUN_MAX_BODY_BYTES } from './routes/run-recipe.ts';
import { memoryExecutionLog } from './testing/memory-executions.ts';
import { memoryUploadStore } from './testing/memory-uploads.ts';
import { TITLES_RECIPE_ID } from './testing/titles-recipe.ts';
import type { ReadPublished } from './backoffice/published.ts';
import type { ReadSnapshot } from '@orakel/content-client/v1';
import { Writable } from 'node:stream';
import pino from 'pino';
import { SettingsResponseSchema } from '@orakel/generator-contract';
import { DEFAULT_LLM_MODEL } from './env.ts';
import { providerAvailability } from './llm/catalog.ts';
import { SETTINGS_PATH } from './routes/settings.ts';
import { TestCallFailureSchema } from '@orakel/generator-contract';
import { memorySettingsStore } from './testing/memory-settings.ts';
import {
  createGeneratorServer,
  hasBearer,
  MAX_BODY_BYTES,
  MISSING_SECTIONS_STATUS,
  TEST_CALL_FAILURE_STATUS,
} from './server.ts';

vi.mock('./recipes/registry.ts', async (importOriginal) => {
  const { withTitlesRecipe } = await import('./testing/titles-recipe.ts');
  return withTitlesRecipe(await importOriginal());
});

const TOKEN = 'token-do-backoffice-para-o-motor-0001';

let server: Server;
let base: string;

// Sem Postgres: o pool aponta para uma porta fechada e só tenta conectar na primeira consulta.
// Os testes daqui param antes do banco (credencial, caminho, período); as consultas de verdade
// ficam no test:contract (test/contract/runs.contract.test.ts).
const pool = new pg.Pool({ connectionString: 'postgres://orakel:x@127.0.0.1:1/orakel', max: 1 });
const db = createDb(pool);
// O registro de execuções fica em memória; o do Postgres é testado no test:contract.
const executions = memoryExecutionLog();
// O relato do erro inesperado (Sentry, no motor): os testes conferem quando ele é chamado.
const report = vi.fn<ReportFailure>();

beforeAll(async () => {
  server = createGeneratorServer(
    {
      GENERATOR_VERSION: '1.2.3',
      GENERATOR_SERVICE_TOKEN: TOKEN,
      GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
      PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
    },
    singleModel(resolveModel('fixture')),
    db,
    undefined,
    { executions, report },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

describe('GET /health', () => {
  it('responde 200 no formato do contrato, sem credencial', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(HealthSchema.parse(await res.json())).toEqual({
      status: 'ok',
      version: '1.2.3',
      contractVersion: 1,
    });
  });
});

describe('demais rotas', () => {
  it.each([
    ['sem Authorization', undefined],
    ['com token errado', `Bearer ${TOKEN}x`],
    ['com outro esquema', `Basic ${TOKEN}`],
    ['com Bearer vazio', 'Bearer '],
  ])('responde 401 %s', async (_, authorization) => {
    const res = await fetch(`${base}/v1/qualquer`, {
      method: 'POST',
      headers: authorization === undefined ? {} : { authorization },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });

  it('exige credencial também em /health com outro método', async () => {
    const res = await fetch(`${base}/health`, { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('com credencial válida, rota inexistente responde 404 no formato do contrato', async () => {
    const res = await fetch(`${base}/v1/qualquer`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(404);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('not_found');
  });
});

describe('consultas de execuções e de custo', () => {
  const get = (path: string, authorization: string | null = `Bearer ${TOKEN}`) =>
    fetch(`${base}${path}`, { headers: authorization === null ? {} : { authorization } });

  it.each([
    '/v1/runs/1',
    '/v1/sites/exemplo/contents/7/runs',
    '/v1/sites/exemplo/cost?from=2026-12-01&to=2026-12-31',
  ])('sem credencial, %s responde 401 sem consultar o banco', async (path) => {
    const res = await get(path, null);
    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });

  it.each([
    ['sem período', '/v1/sites/exemplo/cost'],
    ['sem fim', '/v1/sites/exemplo/cost?from=2026-12-01'],
    ['com fim antes do início', '/v1/sites/exemplo/cost?from=2026-12-02&to=2026-12-01'],
    ['com data malformada', '/v1/sites/exemplo/cost?from=01/12/2026&to=2026-12-31'],
    ['com dia inexistente', '/v1/sites/exemplo/cost?from=2026-02-30&to=2026-03-01'],
    ['com data e hora', '/v1/sites/exemplo/cost?from=2026-12-01T00:00:00Z&to=2026-12-31'],
    ['com site longo demais', `/v1/sites/${'s'.repeat(101)}/cost?from=2026-12-01&to=2026-12-01`],
    ['com conteúdo zero', '/v1/sites/exemplo/contents/0/runs'],
    ['com conteúdo não numérico', '/v1/sites/exemplo/contents/abc/runs'],
    ['com conteúdo acima do integer', '/v1/sites/exemplo/contents/2147483648/runs'],
    ['com codificação inválida', '/v1/sites/%E0%A4%A/cost?from=2026-12-01&to=2026-12-01'],
  ])('%s, responde 400 sem consultar o banco', async (_, path) => {
    const res = await get(path);
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('bad_request');
  });

  it.each(['abc', '0', '-1', '1.5', '1234567890123456'])(
    'id %s fora do formato responde 404 sem consultar o banco',
    async (id) => {
      const res = await get(`/v1/runs/${id}`);
      expect(res.status).toBe(404);
      expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('not_found');
    },
  );

  it.each([
    ['POST', '/v1/runs/1'],
    ['GET', '/v1/runs/1/extra'],
    ['GET', '/v1/sites/exemplo'],
    ['GET', '/v1/sites/exemplo/contents/7'],
  ])('%s %s responde 404', async (method, path) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(404);
  });

  it('com o banco fora do ar, responde 500 internal sem detalhe da conexão', async () => {
    const res = await get('/v1/runs/1');
    expect(res.status).toBe(500);
    const body = ErrorResponseSchema.parse(await res.json());
    expect(body.error.code).toBe('internal');
    expect(JSON.stringify(body)).not.toContain('127.0.0.1');
  });
});

describe('produzir artigo e andamento', () => {
  const auth = { authorization: `Bearer ${TOKEN}` };
  const valid = {
    siteId: 'jardim',
    pipelineId: 'example',
    brief: 'Como podar roseiras.',
    profile: { theme_audience: 'Quem cuida de jardim' },
  };
  const produce = (body: string, headers: Record<string, string> = auth) =>
    fetch(`${base}/v1/productions`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body,
    });

  it.each([
    ['POST', '/v1/productions'],
    ['GET', '/v1/productions/1'],
  ])('sem credencial, %s %s responde 401 sem consultar o banco', async (method, path) => {
    const res = await fetch(`${base}${path}`, {
      method,
      ...(method === 'POST' ? { body: JSON.stringify(valid) } : {}),
    });
    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });

  it.each([
    ['JSON inválido', '{'],
    ['pedido fora do contrato', JSON.stringify({ ...valid, brief: '' })],
    ['sem perfil', JSON.stringify({ ...valid, profile: undefined })],
    ['pipeline desconhecido', JSON.stringify({ ...valid, pipelineId: 'nao-existe' })],
    [
      'corpo acima do teto',
      JSON.stringify({ ...valid, brief: 'x'.repeat(PRODUCE_MAX_BODY_BYTES) }),
    ],
  ])('%s responde 400 sem consultar o banco', async (_, body) => {
    const res = await produce(body);
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('bad_request');
  });

  it.each(['abc', '0', '-1', '1.5', '1234567890123456'])(
    'id %s fora do formato responde 404 sem consultar o banco',
    async (id) => {
      const res = await fetch(`${base}/v1/productions/${id}`, { headers: auth });
      expect(res.status).toBe(404);
      expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('not_found');
    },
  );

  it.each([
    ['GET', '/v1/productions'],
    ['POST', '/v1/productions/1'],
    ['GET', '/v1/productions/1/steps'],
  ])('%s %s responde 404', async (method, path) => {
    const res = await fetch(`${base}${path}`, { method, headers: auth });
    expect(res.status).toBe(404);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('not_found');
  });

  it('id com codificação inválida responde 400', async () => {
    const res = await fetch(`${base}/v1/productions/%E0%A4%A`, { headers: auth });
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('bad_request');
  });

  it.each([
    ['o pedido', () => produce(JSON.stringify(valid))],
    ['a consulta', () => fetch(`${base}/v1/productions/1`, { headers: auth })],
  ])('com o banco fora do ar, %s responde 500 internal', async (_, call) => {
    const res = await call();
    expect(res.status).toBe(500);
    const body = ErrorResponseSchema.parse(await res.json());
    expect(body.error.code).toBe('internal');
    expect(JSON.stringify(body)).not.toContain('127.0.0.1');
  });
});

describe('POST /v1/test-call', () => {
  /** O fetch real, guardado antes de a rede do processo ser bloqueada. */
  const realFetch = globalThis.fetch;
  const call = (body: string, authorization = `Bearer ${TOKEN}`) =>
    realFetch(`${base}/v1/test-call`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body,
    });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('em fixture, responde 200 no formato do contrato sem chamada de rede do motor', async () => {
    const blocked = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
    vi.stubGlobal('fetch', blocked);

    const res = await call(JSON.stringify({ prompt: 'diga oi' }));

    expect(res.status).toBe(200);
    expect(TestCallResponseSchema.parse(await res.json())).toEqual({
      text: fixtureText('diga oi'),
      model: 'fixture',
      usage: FIXTURE_USAGE,
    });
    expect(blocked).not.toHaveBeenCalled();
  });

  it('sem credencial, responde 401 sem chamar o modelo', async () => {
    const res = await call(JSON.stringify({ prompt: 'oi' }), 'Bearer errado');
    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });

  it.each([
    ['JSON inválido', '{prompt'],
    ['fora do schema', JSON.stringify({ texto: 'oi' })],
    ['prompt vazio', JSON.stringify({ prompt: '' })],
    ['corpo grande demais', JSON.stringify({ prompt: 'x'.repeat(MAX_BODY_BYTES) })],
  ])('com %s, responde 400 bad_request', async (_, body) => {
    const res = await call(body);
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('bad_request');
  });

  it('com GET, responde 404', async () => {
    const res = await realFetch(`${base}/v1/test-call`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(404);
  });
});

describe('POST /v1/run-recipe', () => {
  const realFetch = globalThis.fetch;
  const call = (body: string, authorization = `Bearer ${TOKEN}`) =>
    realFetch(`${base}/v1/run-recipe`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body,
    });
  const PROFILE = { theme_audience: 'Receitas veganas.', editorial_style: 'Direto.' };
  const generate = (profile: Record<string, string> = PROFILE) =>
    JSON.stringify({ mode: 'generate', recipeId: EXAMPLE_RECIPE_ID, profile });
  const adjust = (fields: Record<string, unknown> = {}) =>
    JSON.stringify({
      mode: 'adjust',
      recipeId: EXAMPLE_RECIPE_ID,
      profile: PROFILE,
      currentOutput: FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID],
      comment: 'Mais curto.',
      summary: 'Trocado "você" por "a gente".',
      ...fields,
    });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('em fixture, responde 200 com a saída da receita, sem chamada de rede do motor', async () => {
    const blocked = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
    vi.stubGlobal('fetch', blocked);

    const res = await call(generate());

    expect(res.status).toBe(200);
    const body = RunRecipeResponseSchema.parse(await res.json());
    expect(body).toEqual({
      output: FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID],
      recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
      model: 'fixture',
      usage: FIXTURE_USAGE,
      summary: '',
      runId: expect.any(String) as string,
    });
    expect(executions.rows.find((row) => row.id === body.runId)?.close?.outcome).toBe('succeeded');
    expect(exampleRecipe.outputSchema.safeParse(body.output).success).toBe(true);
    expect(blocked).not.toHaveBeenCalled();
  });

  it('em fixture, um ajuste responde 200 com a proposta e o resumo, sem chamada de rede do motor', async () => {
    const blocked = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
    vi.stubGlobal('fetch', blocked);

    const res = await call(adjust());

    expect(res.status).toBe(200);
    expect(RunRecipeResponseSchema.parse(await res.json())).toEqual({
      output: FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID],
      recipe: { id: EXAMPLE_RECIPE_ID, version: exampleRecipe.version },
      model: 'fixture',
      usage: FIXTURE_USAGE,
      summary: FIXTURE_ADJUST_SUMMARY,
      runId: expect.any(String) as string,
    });
    expect(blocked).not.toHaveBeenCalled();
  });

  it('num ajuste com seção exigida vazia, responde o erro de seção ausente', async () => {
    const res = await call(adjust({ profile: { theme_audience: 'Receitas veganas.' } }));
    expect(res.status).toBe(MISSING_SECTIONS_STATUS);
    expect(MissingSectionsErrorSchema.parse(await res.json()).error.missingSections).toEqual([
      'editorial_style',
    ]);
  });

  it('com seção exigida vazia, responde o erro de seção ausente com a lista', async () => {
    const res = await call(generate({ theme_audience: 'Receitas veganas.', editorial_style: '' }));
    expect(res.status).toBe(MISSING_SECTIONS_STATUS);
    expect(MissingSectionsErrorSchema.parse(await res.json()).error.missingSections).toEqual([
      'editorial_style',
    ]);
  });

  it('sem credencial, responde 401', async () => {
    const res = await call(generate(), 'Bearer errado');
    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });

  it.each([
    ['JSON inválido', '{mode'],
    ['fora do contrato', JSON.stringify({ recipeId: EXAMPLE_RECIPE_ID })],
    [
      'receita desconhecida',
      JSON.stringify({ mode: 'generate', recipeId: 'nao-existe', profile: PROFILE }),
    ],
    ['ajuste com proposta fora do formato da receita', adjust({ currentOutput: { titulo: 'x' } })],
    ['corpo acima do teto da rota', generate({ theme_audience: 'x'.repeat(RUN_MAX_BODY_BYTES) })],
  ])('com %s, responde 400 bad_request', async (_, body) => {
    const res = await call(body);
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('bad_request');
  });

  it('aceita um corpo acima do teto da chamada de teste, que ela recusa', async () => {
    // Seis seções de 18 000 "á" (2 bytes cada): ~216 KiB, dentro do contrato.
    const profile = Object.fromEntries(PROFILE_SECTION_IDS.map((id) => [id, 'á'.repeat(18_000)]));
    const body = generate(profile);
    expect(Buffer.byteLength(body)).toBeGreaterThan(100 * 1024);

    expect((await call(body)).status).toBe(200);

    const testCall = await realFetch(`${base}/v1/test-call`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body,
    });
    expect(testCall.status).toBe(400);
    expect(ErrorResponseSchema.parse(await testCall.json()).error.message).toBe(
      'Corpo grande demais',
    );
  });
});

describe('POST /v1/run-recipe e o registro da execução', () => {
  const API_KEY = 'sk-ant-chave-que-nunca-pode-vazar';
  const BODY = JSON.stringify({
    mode: 'generate',
    recipeId: EXAMPLE_RECIPE_ID,
    profile: { theme_audience: 'Receitas veganas.', editorial_style: 'Direto.' },
    source: { siteId: 'exemplo-a', contentId: 7 },
  });

  async function withServer(
    doGenerate: MockLanguageModelV4['doGenerate'],
    options: Parameters<typeof createGeneratorServer>[4],
    test: (post: () => Promise<Response>) => Promise<void>,
  ): Promise<void> {
    const model = {
      id: 'anthropic:claude-haiku-5-5',
      provider: 'anthropic' as const,
      languageModel: new MockLanguageModelV4({ modelId: 'claude-haiku-5-5', doGenerate }),
    };
    const srv = createGeneratorServer(
      {
        GENERATOR_VERSION: '1.2.3',
        GENERATOR_SERVICE_TOKEN: TOKEN,
        GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
        PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
      },
      singleModel(model),
      db,
      undefined,
      options,
    );
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1/run-recipe`;
    try {
      await test(() =>
        fetch(url, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: BODY }),
      );
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  }

  it('com o banco fora do ar, responde 500 internal sem chamar o LLM', async () => {
    const doGenerate = vi.fn<MockLanguageModelV4['doGenerate']>();
    // Sem registro injetado: o do Postgres, sobre o pool que aponta para uma porta fechada.
    await withServer(doGenerate, {}, async (post) => {
      const res = await post();
      expect(res.status).toBe(500);
      expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('internal');
    });
    expect(doGenerate).not.toHaveBeenCalled();
  });

  it('nenhuma coluna do registro tem o token de serviço nem a chave do provedor', async () => {
    const log = memoryExecutionLog();
    const answers = [
      Promise.resolve({
        content: [{ type: 'text' as const, text: JSON.stringify({ text: 'Apresentação.' }) }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage: {
          inputTokens: { total: 30, noCache: 30, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 12, text: 12, reasoning: undefined },
        },
        response: { modelId: 'claude-haiku-5-5' },
        warnings: [],
      }),
      Promise.reject(
        new APICallError({
          message: `falha com x-api-key ${API_KEY} e Bearer ${TOKEN}`,
          url: 'https://api.anthropic.com/v1/messages',
          requestBodyValues: { apiKey: API_KEY },
          statusCode: 401,
          responseBody: `{"error":"${API_KEY}"}`,
          isRetryable: false,
        }),
      ),
    ];
    answers[1]?.catch(() => undefined);
    const doGenerate = vi.fn<MockLanguageModelV4['doGenerate']>(
      () => answers.shift() ?? Promise.reject(new Error('sem resposta')),
    );

    await withServer(doGenerate, { executions: log }, async (post) => {
      expect((await post()).status).toBe(200);
      expect((await post()).status).toBe(503);
    });

    expect(log.rows.map((row) => row.close?.outcome)).toEqual(['succeeded', 'failed']);
    const stored = JSON.stringify(log.rows);
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain(API_KEY);
  });
});

describe('modelo por receita', () => {
  const realFetch = globalThis.fetch;
  const doGenerate = vi.fn(() =>
    Promise.resolve({
      content: [{ type: 'text' as const, text: JSON.stringify({ text: 'Apresentação.' }) }],
      finishReason: { unified: 'stop' as const, raw: undefined },
      usage: {
        inputTokens: { total: 30, noCache: 30, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 12, text: 12, reasoning: undefined },
      },
      response: { modelId: 'claude-sonnet-5-5-20261101' },
      warnings: [],
    }),
  );
  const byRecipe = {
    id: 'anthropic:claude-sonnet-5-5',
    provider: 'anthropic' as const,
    languageModel: new MockLanguageModelV4({ modelId: 'claude-sonnet-5-5', doGenerate }),
  };
  let mixed: Server;
  let mixedBase: string;

  beforeAll(async () => {
    const fixture = resolveModel('fixture');
    mixed = createGeneratorServer(
      {
        GENERATOR_VERSION: '1.2.3',
        GENERATOR_SERVICE_TOKEN: TOKEN,
        GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
        PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
      },
      {
        default: fixture,
        forRecipe: (recipeId) =>
          Promise.resolve(recipeId === EXAMPLE_RECIPE_ID ? byRecipe : fixture),
      },
      db,
      undefined,
      { executions },
    );
    await new Promise<void>((resolve) => mixed.listen(0, '127.0.0.1', resolve));
    mixedBase = `http://127.0.0.1:${(mixed.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => mixed.close(resolve));
  });

  const post = (path: string, body: unknown) =>
    realFetch(`${mixedBase}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
    });

  it('executar receita responde com o modelo da receita', async () => {
    const res = await post('/v1/run-recipe', {
      mode: 'generate',
      recipeId: EXAMPLE_RECIPE_ID,
      profile: { theme_audience: 'Receitas veganas.', editorial_style: 'Direto.' },
    });
    expect(res.status).toBe(200);
    expect(RunRecipeResponseSchema.parse(await res.json()).model).toBe(
      'anthropic:claude-sonnet-5-5-20261101',
    );
    expect(doGenerate).toHaveBeenCalledTimes(1);
  });

  it('a chamada de teste continua no modelo padrão', async () => {
    const res = await post('/v1/test-call', { prompt: 'oi' });
    expect(res.status).toBe(200);
    expect(TestCallResponseSchema.parse(await res.json()).model).toBe('fixture');
    expect(doGenerate).not.toHaveBeenCalled();
  });
});

describe('POST /v1/test-call com o provedor sem responder', () => {
  it('responde 503 provider_unavailable antes dos 4 s do cliente', async () => {
    const hanging = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise<never>((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason as Error));
        }),
    });
    const slow = createGeneratorServer(
      {
        GENERATOR_VERSION: '1.2.3',
        GENERATOR_SERVICE_TOKEN: TOKEN,
        GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
        PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
      },
      singleModel({
        id: 'anthropic:claude-haiku-5-5',
        provider: 'anthropic',
        languageModel: hanging,
      }),
      db,
    );
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
    const started = Date.now();
    try {
      const res = await fetch(
        `http://127.0.0.1:${(slow.address() as AddressInfo).port}/v1/test-call`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify({ prompt: 'oi' }),
        },
      );
      expect(res.status).toBe(503);
      expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('provider_unavailable');
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      await new Promise((resolve) => slow.close(resolve));
    }
  });
});

describe('relato do erro inesperado', () => {
  const auth = { authorization: `Bearer ${TOKEN}` };
  afterEach(() => {
    report.mockClear();
  });

  it('o 500 internal é relatado uma vez, com o método e a rota sem query', async () => {
    const res = await fetch(`${base}/v1/productions/1?x=segredo`, { headers: auth });
    expect(res.status).toBe(500);
    expect(report).toHaveBeenCalledOnce();
    expect(report.mock.calls[0]?.[0].tags).toEqual({ method: 'GET', route: '/v1/productions/1' });
  });

  it.each([
    ['400', () => fetch(`${base}/v1/test-call`, { method: 'POST', headers: auth, body: '{' }), 400],
    ['401', () => fetch(`${base}/v1/test-call`, { method: 'POST', body: '{}' }), 401],
    ['404', () => fetch(`${base}/v1/nada`, { headers: auth }), 404],
    [
      '422',
      () =>
        fetch(`${base}/v1/run-recipe`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({
            mode: 'generate',
            recipeId: EXAMPLE_RECIPE_ID,
            profile: { theme_audience: 'Receitas veganas.', editorial_style: '' },
            source: { siteId: 'exemplo-a', contentId: 7 },
          }),
        }),
      MISSING_SECTIONS_STATUS,
    ],
  ])('a resposta de erro prevista %s não é relatada', async (_, call, status) => {
    expect((await call()).status).toBe(status);
    expect(report).not.toHaveBeenCalled();
  });

  it('o provedor indisponível (503) não é relatado', async () => {
    const model = {
      id: 'anthropic:claude-haiku-5-5',
      provider: 'anthropic' as const,
      languageModel: new MockLanguageModelV4({
        modelId: 'claude-haiku-5-5',
        doGenerate: () =>
          Promise.reject(
            new APICallError({
              message: 'indisponível',
              url: 'https://api.anthropic.com/v1/messages',
              requestBodyValues: {},
              statusCode: 529,
              isRetryable: true,
            }),
          ),
      }),
    };
    const srv = createGeneratorServer(
      {
        GENERATOR_VERSION: '1.2.3',
        GENERATOR_SERVICE_TOKEN: TOKEN,
        GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
        PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
      },
      singleModel(model),
      db,
      undefined,
      { executions: memoryExecutionLog(), report },
    );
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    try {
      const port = (srv.address() as AddressInfo).port;
      const res = await fetch(`http://127.0.0.1:${String(port)}/v1/test-call`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ prompt: 'Olá' }),
      });
      expect(res.status).toBe(503);
      expect(report).not.toHaveBeenCalled();
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  });
});

describe('hasBearer', () => {
  it('aceita só o token esperado, em qualquer tamanho', () => {
    expect(hasBearer(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(hasBearer('Bearer curto', TOKEN)).toBe(false);
    expect(hasBearer(`Bearer ${TOKEN}${TOKEN}`, TOKEN)).toBe(false);
    expect(hasBearer(TOKEN, TOKEN)).toBe(false);
    expect(hasBearer(undefined, TOKEN)).toBe(false);
  });
});

describe('POST /v1/run-recipe com títulos publicados', () => {
  const BODY = JSON.stringify({
    mode: 'generate',
    recipeId: TITLES_RECIPE_ID,
    profile: { theme_audience: 'Receitas veganas.' },
    source: { siteId: 'jardim' },
  });

  async function withTitlesServer(
    readPublished: ReadPublished | undefined,
    doGenerate: MockLanguageModelV4['doGenerate'],
    test: (res: Response) => Promise<void>,
  ): Promise<void> {
    const srv = createGeneratorServer(
      {
        GENERATOR_VERSION: '1.2.3',
        GENERATOR_SERVICE_TOKEN: TOKEN,
        GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
        PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
      },
      singleModel({
        id: 'anthropic:claude-haiku-5-5',
        provider: 'anthropic',
        languageModel: new MockLanguageModelV4({ modelId: 'claude-haiku-5-5', doGenerate }),
      }),
      db,
      undefined,
      {
        executions: memoryExecutionLog(),
        ...(readPublished === undefined ? {} : { readPublished }),
      },
    );
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1/run-recipe`;
    try {
      await test(
        await fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${TOKEN}` },
          body: BODY,
        }),
      );
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  }

  it('usa o leitor injetado e leva os títulos ao pedido do LLM', async () => {
    const readPublished = vi.fn<ReadPublished>(() =>
      Promise.resolve({
        contents: [{ kind: 'article', title: 'Tofu crocante' }],
      } as unknown as ReadSnapshot),
    );
    const doGenerate = vi.fn<MockLanguageModelV4['doGenerate']>(() =>
      Promise.resolve({
        content: [{ type: 'text' as const, text: JSON.stringify({ text: 'ok' }) }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage: {
          inputTokens: { total: 30, noCache: 30, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 12, text: 12, reasoning: undefined },
        },
        response: { modelId: 'claude-haiku-5-5' },
        warnings: [],
      }),
    );

    await withTitlesServer(readPublished, doGenerate, async (res) => {
      expect(res.status).toBe(200);
      expect(RunRecipeResponseSchema.parse(await res.json()).output).toEqual({ text: 'ok' });
    });
    expect(readPublished.mock.calls[0]?.[0]).toBe('jardim');
    expect(JSON.stringify(doGenerate.mock.calls[0]?.[0].prompt)).toContain('- Tofu crocante');
  });

  it('leitura que falha: 500 internal do contrato, sem chamar o LLM', async () => {
    const doGenerate = vi.fn<MockLanguageModelV4['doGenerate']>();
    const readPublished = vi.fn<ReadPublished>(() => Promise.reject(new Error('fora do ar')));

    await withTitlesServer(readPublished, doGenerate, async (res) => {
      expect(res.status).toBe(500);
      expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('internal');
    });
    expect(doGenerate).not.toHaveBeenCalled();
  });
});

describe('POST /v1/regenerate-image', () => {
  const realFetch = globalThis.fetch;
  const REQUEST = {
    source: { siteId: 'jardim', contentId: 7 },
    profile: { theme_audience: 'Jardinagem.', visual_style: 'Fotos claras.' },
    title: 'Como podar roseiras',
    currentAlt: 'Roseira recém-podada',
    comment: 'Mostre a tesoura em primeiro plano.',
  };
  const runs = memoryExecutionLog();
  const uploads = memoryUploadStore();
  const registered: unknown[] = [];
  let imageServer: Server;
  let imageBase: string;

  const call = (target: string, body: unknown, authorization = `Bearer ${TOKEN}`) =>
    realFetch(`${target}${REGENERATE_IMAGE_PATH}`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    imageServer = createGeneratorServer(
      {
        GENERATOR_VERSION: '1.2.3',
        GENERATOR_SERVICE_TOKEN: TOKEN,
        GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
        PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
      },
      singleModel(resolveModel('fixture')),
      db,
      undefined,
      {
        executions: runs,
        report,
        imageModels: singleImageModel(fixtureImageModel()),
        uploadImage: createImageUploader(uploads, {
          baseUrl: 'http://backoffice-web:3000',
          token: 'token-do-motor-para-o-backoffice-0001',
          fetch: (_, init) => {
            registered.push(JSON.parse(init?.body as string));
            return Promise.resolve(new Response('{}', { status: 201 }));
          },
        }),
      },
    );
    await new Promise<void>((resolve) => imageServer.listen(0, '127.0.0.1', resolve));
    imageBase = `http://127.0.0.1:${(imageServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => imageServer.close(resolve));
  });

  it('em fixture, responde 200 com a chave do envio e o texto alternativo', async () => {
    const res = await call(imageBase, REQUEST);

    expect(res.status).toBe(200);
    const { uploadKey, alt } = RegenerateImageResponseSchema.parse(await res.json());
    expect(alt).not.toBe('');
    expect([...uploads.objects.keys()]).toEqual([uploadKey]);
    expect(registered).toEqual([expect.objectContaining({ siteId: 'jardim', uploadKey })]);
    expect(runs.rows.map((row) => row.open.source)).toEqual([REQUEST.source, REQUEST.source]);
  });

  it('sem credencial, responde 401', async () => {
    const res = await call(imageBase, REQUEST, 'Bearer errado');

    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });

  it('pedido fora do schema responde 400 bad_request', async () => {
    const res = await call(imageBase, { ...REQUEST, comment: '' });

    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('bad_request');
  });

  it('sem a seção de estilo visual, responde o erro de seção ausente com a lista', async () => {
    const res = await call(imageBase, { ...REQUEST, profile: { theme_audience: 'Jardinagem.' } });

    expect(res.status).toBe(MISSING_SECTIONS_STATUS);
    expect(MissingSectionsErrorSchema.parse(await res.json()).error.missingSections).toEqual([
      'visual_style',
    ]);
  });

  it('com GET, responde 404', async () => {
    const res = await realFetch(`${imageBase}${REGENERATE_IMAGE_PATH}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });

    expect(res.status).toBe(404);
  });

  it('servidor sem o modelo de imagem ou sem a gravação do envio responde 500 internal', async () => {
    const res = await call(base, REQUEST);

    expect(res.status).toBe(500);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('internal');
  });
});

describe('GET e PUT /v1/settings', () => {
  const API_KEY = 'sk-ant-chave-que-nunca-pode-vazar';
  const ENV = {
    GENERATOR_VERSION: '1.2.3',
    GENERATOR_SERVICE_TOKEN: TOKEN,
    GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
    PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
  };
  const choice = {
    provider: 'anthropic',
    defaultModel: 'anthropic:claude-sonnet-5-5',
    recipeModels: { [EXAMPLE_RECIPE_ID]: DEFAULT_LLM_MODEL },
    savedBy: 'admin@exemplo.com',
  };

  type Call = (method: 'GET' | 'PUT', body?: unknown, authorization?: string) => Promise<Response>;

  async function withServer(
    options: Parameters<typeof createGeneratorServer>[4],
    test: (call: Call) => Promise<void>,
    logger?: pino.Logger,
  ): Promise<void> {
    const srv = createGeneratorServer(
      ENV,
      singleModel(resolveModel('fixture')),
      db,
      logger,
      options,
    );
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}${SETTINGS_PATH}`;
    try {
      await test((method, body, authorization = `Bearer ${TOKEN}`) =>
        fetch(url, {
          method,
          headers: authorization === '' ? {} : { authorization },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  }

  const settings = (apiKey: string | undefined = API_KEY) => ({
    installation: { defaultModel: DEFAULT_LLM_MODEL, recipeModels: {}, imageModel: 'fixture' },
    availability: providerAvailability({ anthropic: apiKey }),
    store: memorySettingsStore(),
  });

  it('as duas rotas recusam pedido sem o Bearer com 401, sem gravar', async () => {
    const options = settings();
    await withServer({ settings: options }, async (call) => {
      for (const authorization of ['', `Bearer ${TOKEN}x`]) {
        const read = await call('GET', undefined, authorization);
        expect(read.status).toBe(401);
        expect(ErrorResponseSchema.parse(await read.json()).error.code).toBe('unauthorized');
        const save = await call('PUT', choice, authorization);
        expect(save.status).toBe(401);
        expect(ErrorResponseSchema.parse(await save.json()).error.code).toBe('unauthorized');
      }
    });
    expect(options.store.saves).toBe(0);
  });

  it('lê a instalação, salva uma escolha e a leitura seguinte a devolve como salva', async () => {
    await withServer({ settings: settings() }, async (call) => {
      const before = await call('GET');
      expect(before.status).toBe(200);
      const installation = SettingsResponseSchema.parse(await before.json());
      expect(installation.current).toEqual({
        origin: 'installation',
        provider: 'anthropic',
        defaultModel: DEFAULT_LLM_MODEL,
        recipeModels: {},
        image: { origin: 'installation', provider: 'fixture', model: 'fixture' },
      });
      expect(installation.providers.map((provider) => provider.available)).toEqual([
        true,
        false,
        false,
      ]);

      const save = await call('PUT', choice);
      expect(save.status).toBe(200);
      const saved = SettingsResponseSchema.parse(await save.json());
      expect(saved.current).toMatchObject({ origin: 'saved', ...choice });

      const after = await call('GET');
      expect(SettingsResponseSchema.parse(await after.json()).current).toEqual(saved.current);
    });
  });

  it('sem LLM_API_KEY, a Anthropic sai indisponível e a gravação é recusada com 400', async () => {
    const options = { ...settings(), availability: providerAvailability({}) };
    await withServer({ settings: options }, async (call) => {
      const read = SettingsResponseSchema.parse(await (await call('GET')).json());
      expect(read.providers.map((provider) => provider.available)).toEqual([false, false, false]);
      const save = await call('PUT', choice);
      expect(save.status).toBe(400);
      expect(ErrorResponseSchema.parse(await save.json()).error.code).toBe('bad_request');
    });
    expect(options.store.saves).toBe(0);
  });

  it('corpo que não é JSON responde 400, e outro método na rota, 404', async () => {
    await withServer({ settings: settings() }, async (call) => {
      const url = (await call('GET')).url;
      const invalid = await fetch(url, {
        method: 'PUT',
        headers: { authorization: `Bearer ${TOKEN}` },
        body: '{',
      });
      expect(invalid.status).toBe(400);
      const post = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify(choice),
      });
      expect(post.status).toBe(404);
    });
  });

  it('sem a configuração vinda do boot, as duas rotas respondem internal', async () => {
    await withServer({}, async (call) => {
      for (const res of [await call('GET'), await call('PUT', choice)]) {
        expect(res.status).toBe(500);
        expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('internal');
      }
    });
  });

  it('nenhuma resposta, linha de log ou linha gravada tem a chave do provedor nem o token', async () => {
    let log = '';
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        log += chunk.toString();
        done();
      },
    });
    const options = settings();
    const responses: string[] = [];
    await withServer(
      { settings: options },
      async (call) => {
        const calls = [
          await call('GET'),
          await call('PUT', choice),
          await call('GET'),
          await call('PUT', { ...choice, provider: 'openai' }),
          await call('PUT', { ...choice, defaultModel: API_KEY }),
          await call('PUT', { ...choice, recipeModels: { [API_KEY]: DEFAULT_LLM_MODEL } }),
          await call('PUT', 'texto'),
          await call('GET', undefined, ''),
        ];
        expect(calls.map((res) => res.status)).toEqual([200, 200, 200, 400, 400, 400, 400, 401]);
        for (const res of calls) responses.push(await res.text());
      },
      pino({ level: 'trace' }, stream),
    );

    expect(options.store.saves).toBe(1);
    expect(log).toContain('configuração do provedor de IA salva');
    for (const text of [...responses, log, JSON.stringify(options.store.saved)]) {
      expect(text).not.toContain(API_KEY);
      expect(text).not.toContain(TOKEN);
    }
  });
});

describe('a configuração salva vale na geração seguinte (platform#1252)', () => {
  const API_KEY = 'sk-ant-chave-que-nunca-pode-vazar';
  const ENV = {
    GENERATOR_VERSION: '1.2.3',
    GENERATOR_SERVICE_TOKEN: TOKEN,
    GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
    PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
  };
  const SONNET = 'anthropic:claude-sonnet-5-5';
  const OPUS = 'anthropic:claude-opus-5-5';
  // A instalação: um padrão (LLM_MODEL) e um modelo só para a receita de exemplo
  // (LLM_RECIPE_MODELS), com ids que o catálogo não tem, para não se confundirem com os salvos.
  const INSTALLATION_DEFAULT = 'anthropic:instalacao-padrao';
  const INSTALLATION_EXAMPLE = 'anthropic:instalacao-exemplo';
  const PROFILE = { theme_audience: 'Receitas veganas.', editorial_style: 'Direto.' };

  /** O id pedido com o modelo de teste por baixo: nenhuma chamada sai para a rede. */
  const fake = (id: string) => ({ ...resolveModel('fixture'), id, provider: 'anthropic' as const });
  const installation: ModelSet = {
    default: fake(INSTALLATION_DEFAULT),
    forRecipe: (recipeId) =>
      Promise.resolve(
        fake(recipeId === EXAMPLE_RECIPE_ID ? INSTALLATION_EXAMPLE : INSTALLATION_DEFAULT),
      ),
  };

  type Calls = {
    save: (choice: {
      defaultModel: string;
      recipeModels: Record<string, string>;
    }) => Promise<Response>;
    run: (recipeId: string) => Promise<Response>;
    /** O modelo gravado na execução mais recente. */
    lastModel: () => string | undefined;
    rows: () => number;
  };

  /** Um servidor com o armazenamento em memória servindo as rotas de configuração e os modelos. */
  async function withServer(
    test: (calls: Calls) => Promise<void>,
    read?: () => Promise<never>,
    resolve: (id: string) => ResolvedModel = fake,
  ): Promise<void> {
    const log = memoryExecutionLog();
    const store = memorySettingsStore();
    const models = settingsModels(read === undefined ? store : { read }, installation, resolve);
    const srv = createGeneratorServer(ENV, models, db, undefined, {
      executions: log,
      settings: {
        installation: {
          defaultModel: INSTALLATION_DEFAULT,
          recipeModels: { [EXAMPLE_RECIPE_ID]: INSTALLATION_EXAMPLE },
          imageModel: 'fixture',
        },
        availability: providerAvailability({ anthropic: API_KEY }),
        store,
      },
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const headers = { authorization: `Bearer ${TOKEN}` };
    try {
      await test({
        save: (choice) =>
          fetch(`${origin}${SETTINGS_PATH}`, {
            method: 'PUT',
            headers,
            body: JSON.stringify({
              provider: 'anthropic',
              savedBy: 'admin@exemplo.com',
              ...choice,
            }),
          }),
        run: (recipeId) =>
          fetch(`${origin}/v1/run-recipe`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ mode: 'generate', recipeId, profile: PROFILE }),
          }),
        lastModel: () => log.rows.at(-1)?.open.model,
        rows: () => log.rows.length,
      });
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  }

  it('provedor em vigor sem chave: 503 provider_unavailable que nomeia o provedor, com a execução registrada', async () => {
    await withServer(
      async ({ save, run, lastModel, rows }) => {
        expect((await save({ defaultModel: SONNET, recipeModels: {} })).status).toBe(200);

        const res = await run(EXAMPLE_RECIPE_ID);

        expect(res.status).toBe(503);
        const text = await res.text();
        const body = ErrorResponseSchema.parse(JSON.parse(text));
        expect(body.error.code).toBe('provider_unavailable');
        expect(body.error.message).toContain('anthropic');
        expect(text).not.toContain(API_KEY);
        expect(rows()).toBe(1);
        expect(lastModel()).toBe(SONNET);
      },
      undefined,
      // A chave saiu do ambiente depois de alguém salvar; a de outro provedor não serve.
      (id) => resolveModel(id, { openai: API_KEY }),
    );
  });

  it('sem configuração salva, as execuções registram os modelos da instalação', async () => {
    await withServer(async ({ run, lastModel }) => {
      expect((await run(EXAMPLE_RECIPE_ID)).status).toBe(200);
      expect(lastModel()).toBe(INSTALLATION_EXAMPLE);
      expect((await run(SITE_PROFILE_RECIPE_ID)).status).toBe(200);
      expect(lastModel()).toBe(INSTALLATION_DEFAULT);
    });
  });

  it('depois de salvar outro modelo padrão, a execução seguinte o registra, no mesmo servidor', async () => {
    await withServer(async ({ save, run, lastModel }) => {
      expect((await run(SITE_PROFILE_RECIPE_ID)).status).toBe(200);
      expect(lastModel()).toBe(INSTALLATION_DEFAULT);

      expect((await save({ defaultModel: SONNET, recipeModels: {} })).status).toBe(200);
      const res = await run(SITE_PROFILE_RECIPE_ID);
      expect(res.status).toBe(200);
      expect(lastModel()).toBe(SONNET);
      // Com linha salva, o mapa da instalação deixa de valer: o exemplo também usa o padrão salvo.
      expect((await run(EXAMPLE_RECIPE_ID)).status).toBe(200);
      expect(lastModel()).toBe(SONNET);

      expect((await save({ defaultModel: OPUS, recipeModels: {} })).status).toBe(200);
      expect((await run(SITE_PROFILE_RECIPE_ID)).status).toBe(200);
      expect(lastModel()).toBe(OPUS);
    });
  });

  it('o modelo definido para uma receita vale só para ela', async () => {
    await withServer(async ({ save, run, lastModel }) => {
      const saved = await save({
        defaultModel: SONNET,
        recipeModels: { [EXAMPLE_RECIPE_ID]: OPUS },
      });
      expect(saved.status).toBe(200);

      expect((await run(EXAMPLE_RECIPE_ID)).status).toBe(200);
      expect(lastModel()).toBe(OPUS);
      expect((await run(SITE_PROFILE_RECIPE_ID)).status).toBe(200);
      expect(lastModel()).toBe(SONNET);
    });
  });

  it('configuração ilegível: 500 internal do contrato, sem execução aberta', async () => {
    await withServer(
      async ({ run, rows }) => {
        const res = await run(EXAMPLE_RECIPE_ID);

        expect(res.status).toBe(500);
        expect(ErrorResponseSchema.parse(await res.json()).error).toEqual({
          code: 'internal',
          message: 'Não foi possível ler a configuração do provedor de IA',
        });
        expect(rows()).toBe(0);
      },
      () => Promise.reject(new Error('connect ECONNREFUSED')),
    );
  });
});

describe('POST /v1/test-call com a escolha de provedor e modelo', () => {
  const API_KEY = 'sk-ant-chave-que-nunca-pode-vazar';
  const ENV = {
    GENERATOR_VERSION: '1.2.3',
    GENERATOR_SERVICE_TOKEN: TOKEN,
    GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
    PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
  };
  const CHOSEN = 'anthropic:claude-sonnet-5-5';
  const body = { prompt: 'diga oi', provider: 'anthropic', model: CHOSEN };

  type Call = (path: string, payload?: unknown) => Promise<Response>;

  /** Servidor com o padrão em fixture e a escolha resolvida num modelo simulado do provedor. */
  async function withServer(
    doGenerate: MockLanguageModelV4['doGenerate'],
    test: (call: Call) => Promise<void>,
    { apiKey = API_KEY, logger }: { apiKey?: string; logger?: pino.Logger } = {},
  ) {
    const store = memorySettingsStore();
    const resolved = vi.fn((id: string) => ({
      id,
      provider: 'anthropic' as const,
      languageModel: new MockLanguageModelV4({
        provider: 'anthropic.messages',
        modelId: id.replace('anthropic:', ''),
        doGenerate,
      }),
    }));
    const srv = createGeneratorServer(ENV, singleModel(resolveModel('fixture')), db, logger, {
      settings: {
        installation: { defaultModel: DEFAULT_LLM_MODEL, recipeModels: {}, imageModel: 'fixture' },
        availability: providerAvailability({ anthropic: apiKey }),
        store,
        resolveModel: resolved,
      },
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      await test((path, payload) =>
        fetch(`${origin}${path}`, {
          method: payload === undefined ? 'GET' : 'POST',
          headers: { authorization: `Bearer ${TOKEN}` },
          ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        }),
      );
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
    return { store, resolved };
  }

  const answer = () =>
    Promise.resolve({
      content: [{ type: 'text' as const, text: 'oi' }],
      finishReason: { unified: 'stop' as const, raw: undefined },
      usage: {
        inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      response: { modelId: 'claude-sonnet-5-5-20261001' },
      warnings: [],
    });

  it('responde com o modelo escolhido sem alterar a configuração em vigor', async () => {
    const doGenerate = vi.fn(answer);
    const { store, resolved } = await withServer(doGenerate, async (call) => {
      const before = SettingsResponseSchema.parse(await (await call(SETTINGS_PATH)).json());

      const res = await call('/v1/test-call', body);
      expect(res.status).toBe(200);
      expect(TestCallResponseSchema.parse(await res.json())).toEqual({
        text: 'oi',
        model: 'anthropic:claude-sonnet-5-5-20261001',
        usage: { inputTokens: 3, outputTokens: 1 },
      });

      const after = SettingsResponseSchema.parse(await (await call(SETTINGS_PATH)).json());
      expect(after.current).toEqual(before.current);
      expect(after.current.origin).toBe('installation');
    });
    expect(resolved).toHaveBeenCalledExactlyOnceWith(CHOSEN);
    expect(doGenerate).toHaveBeenCalledTimes(1);
    expect(store.saves).toBe(0);
  });

  it('sem a escolha no corpo, o mesmo servidor responde pelo modelo padrão', async () => {
    const doGenerate = vi.fn(answer);
    const { resolved } = await withServer(doGenerate, async (call) => {
      const res = await call('/v1/test-call', { prompt: 'diga oi' });
      expect(res.status).toBe(200);
      expect(TestCallResponseSchema.parse(await res.json())).toEqual({
        text: fixtureText('diga oi'),
        model: 'fixture',
        usage: FIXTURE_USAGE,
      });
    });
    expect(resolved).not.toHaveBeenCalled();
    expect(doGenerate).not.toHaveBeenCalled();
  });

  it('provedor sem chave responde provider_not_available no schema da falha tipada', async () => {
    const doGenerate = vi.fn(answer);
    await withServer(
      doGenerate,
      async (call) => {
        for (const choice of [
          { provider: 'anthropic', model: CHOSEN },
          { provider: 'openai', model: 'openai:qualquer-modelo' },
        ]) {
          const res = await call('/v1/test-call', { prompt: 'oi', ...choice });
          expect(res.status).toBe(TEST_CALL_FAILURE_STATUS);
          const payload: unknown = await res.json();
          expect(TestCallFailureSchema.parse(payload).error.code).toBe('provider_not_available');
          expect(ErrorResponseSchema.safeParse(payload).success).toBe(false);
        }
      },
      { apiKey: '' },
    );
    expect(doGenerate).not.toHaveBeenCalled();
  });

  it('modelo fora do catálogo e escolha pela metade respondem 400 sem chamar o provedor', async () => {
    const doGenerate = vi.fn(answer);
    await withServer(doGenerate, async (call) => {
      for (const invalid of [
        { ...body, model: 'anthropic:inexistente' },
        { prompt: 'oi', provider: 'anthropic' },
        { prompt: 'oi', model: CHOSEN },
      ]) {
        const res = await call('/v1/test-call', invalid);
        expect(res.status).toBe(400);
        expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('bad_request');
      }
    });
    expect(doGenerate).not.toHaveBeenCalled();
  });

  it('recusa do provedor responde provider_rejected com o status, sem a mensagem nem a chave', async () => {
    const PROVIDER_MESSAGE = 'mensagem-interna-do-provedor';
    const doGenerate = vi.fn(() =>
      Promise.reject(
        new APICallError({
          message: `${PROVIDER_MESSAGE} com x-api-key ${API_KEY}`,
          url: 'https://api.anthropic.com/v1/messages',
          requestBodyValues: { apiKey: API_KEY },
          statusCode: 401,
          responseBody: `{"error":"${PROVIDER_MESSAGE} ${API_KEY}"}`,
          isRetryable: false,
        }),
      ),
    );
    let logged = '';
    const logger = pino(
      { level: 'trace' },
      new Writable({
        write(chunk: Buffer, _, done) {
          logged += chunk.toString();
          done();
        },
      }),
    );
    let text = '';
    await withServer(
      doGenerate,
      async (call) => {
        const res = await call('/v1/test-call', body);
        expect(res.status).toBe(TEST_CALL_FAILURE_STATUS);
        text = await res.text();
      },
      { logger },
    );
    expect(TestCallFailureSchema.parse(JSON.parse(text)).error).toEqual({
      code: 'provider_rejected',
      message: 'O provedor recusou a chamada (401)',
      providerStatus: 401,
    });
    expect(logged).toContain('401');
    for (const secret of [API_KEY, PROVIDER_MESSAGE]) {
      expect(text).not.toContain(secret);
      expect(logged).not.toContain(secret);
    }
  });

  it('servidor sem o resolvedor do boot responde 500 internal ao pedido com escolha', async () => {
    const res = await fetch(`${base}/v1/test-call`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(500);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('internal');
  });
});
