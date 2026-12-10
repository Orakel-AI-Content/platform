import { readFile } from 'node:fs/promises';
import {
  ProduceArticleRequestSchema,
  RESEARCH_RECIPE_ID,
  ResearchOutlineSchema,
} from '@orakel/generator-contract';
import { and, eq } from 'drizzle-orm';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPublishedReader } from '../../src/backoffice/published.ts';
import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productions, productionSteps } from '../../src/db/schema.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { createExecutionLog } from '../../src/executions.ts';
import { migrateQueue } from '../../src/jobs/runner.ts';
import { FIXTURE_RECIPE_OUTPUTS } from '../../src/llm/fixture.ts';
import { MODEL_CATALOG } from '../../src/llm/catalog.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleImageModel } from '../../src/llm/image.ts';
import { resolveModel, singleModel } from '../../src/llm/model.ts';
import { FIXTURE_PAGE } from '../../src/llm/search.ts';
import {
  ARTICLE_PIPELINE_ID,
  articlePipeline,
  RESEARCH_STAGE_ID,
} from '../../src/pipelines/article.ts';
import { costUsd, WEB_SEARCH_PRICE_USD } from '../../src/pricing.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { getContentResearch } from '../../src/routes/runs.ts';
import { fakeContents, fakeMediaUploads } from './fake-contents.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Pesquisa na web pelo OpenRouter (platform#1262). Pipeline do artigo no Postgres de verdade, pelo
// registro real, com o modelo real do `resolveModel` e a API do OpenRouter simulada no `fetch`
// global: a etapa `research` manda só a busca do OpenRouter, com o motor `exa` e o teto de buscas,
// e grava as fontes das anotações `url_citation` que o provedor devolve, não do texto do modelo.

const BACKOFFICE_URL = 'http://backoffice-web:3000';
const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';
const OPENROUTER_KEY = 'sk-or-chave-do-openrouter-que-nunca-pode-vazar';
const MODEL_ID = MODEL_CATALOG.openrouter[0];
const ATTACHMENT = 'ANEXO-DA-PAUTA: a poda de inverno vai de junho a agosto.';
const USAGE = { inputTokens: 40, outputTokens: 9 };
/** Buscas que o provedor diz ter cobrado na chamada da pesquisa. */
const SEARCHES = 2;
/** Endereço escrito só no texto da resposta, sem anotação: não pode virar fonte. */
const ONLY_IN_TEXT = 'https://citada.example/so-no-texto';

const citation = (url: string, title?: string) => ({
  type: 'url_citation',
  url_citation: { url, ...(title === undefined ? {} : { title }), content: 'Trecho da página.' },
});

/** As anotações da busca simulada: a página que a escrita fixa linka, repetida, e uma sem título. */
const ANNOTATIONS = [
  citation(FIXTURE_PAGE.url, FIXTURE_PAGE.title),
  citation('https://b.example/inverno'),
  citation(FIXTURE_PAGE.url, 'Outro título da mesma página'),
];
/** O roteiro que o modelo devolve, com um endereço escrito no texto. */
const OUTLINE = {
  ...(FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID] as object),
  angle: `Ângulo tirado de ${ONLY_IN_TEXT}.`,
};
const SOURCES = [
  { url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.title },
  { url: 'https://b.example/inverno', title: 'https://b.example/inverno' },
];

type Sent = { url: string; name: string; body: Record<string, unknown> };

/**
 * Resposta do `/chat/completions` com a saída fixa da receita; a pesquisa traz a busca e, quando
 * dado, o custo que o provedor informa (`usage.cost`).
 */
function respond(name: string, researchCost?: number): Response {
  const research = name === RESEARCH_RECIPE_ID;
  const output = research ? OUTLINE : FIXTURE_RECIPE_OUTPUTS[name];
  return Response.json({
    id: 'gen-1',
    object: 'chat.completion',
    created: 1,
    model: MODEL_ID.slice('openrouter:'.length),
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify(output),
          ...(research ? { annotations: ANNOTATIONS } : {}),
        },
      },
    ],
    usage: {
      prompt_tokens: USAGE.inputTokens,
      completion_tokens: USAGE.outputTokens,
      total_tokens: USAGE.inputTokens + USAGE.outputTokens,
      ...(research ? { server_tool_use_details: { web_search_requests: SEARCHES } } : {}),
      ...(research && researchCost !== undefined ? { cost: researchCost } : {}),
    },
  });
}

let temp: TempDatabase;
let db: Db;
beforeEach(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  await migrateQueue(temp.pool, pino({ level: 'silent' }));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await temp.drop();
});

/** Leitor do publicado que serve o snapshot de exemplo do modelo de conteúdo, sem rede. */
async function exampleSnapshot(): Promise<RunStageDeps['readPublished']> {
  const body = await readFile(
    new URL(import.meta.resolve('@orakel/content-model/fixtures/v1/exemplo-a.ndjson')),
    'utf8',
  );
  return createPublishedReader({
    baseUrl: BACKOFFICE_URL,
    token: GENERATOR_TOKEN,
    fetch: () => Promise.resolve(new Response(body)),
  });
}

/**
 * Roda o pipeline do artigo inteiro, com a API do OpenRouter simulada. Com `researchCost`, a
 * resposta da pesquisa informa esse custo; as outras etapas seguem sem custo informado.
 */
async function produce(researchCost?: number) {
  const sent: Sent[] = [];
  const api: typeof fetch = (input, init) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
      string,
      unknown
    >;
    const name =
      (body['response_format'] as { json_schema?: { name?: string } } | undefined)?.json_schema
        ?.name ?? '';
    sent.push({ url: input instanceof Request ? input.url : String(input), name, body });
    return Promise.resolve(respond(name, researchCost));
  };
  vi.stubGlobal('fetch', api);

  const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
  const uploads = fakeMediaUploads(BACKOFFICE_URL, GENERATOR_TOKEN);
  const deps: RunStageDeps = {
    db,
    models: singleModel(resolveModel(MODEL_ID, { openrouter: OPENROUTER_KEY })),
    imageModels: singleImageModel(fixtureImageModel()),
    log: createExecutionLog(db),
    logger: pino({ level: 'silent' }),
    maxAttempts: 3,
    readPublished: await exampleSnapshot(),
    deliverContent: contents.deliverContent,
    deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
    storeImage: uploads.storeImage,
    costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
    bodyImagesMax: 2,
    maxRunning: 2,
    notifyStop: noStopNotice,
    enqueue: () => Promise.resolve(),
  };
  const request = ProduceArticleRequestSchema.parse({
    siteId: 'exemplo-a',
    pipelineId: ARTICLE_PIPELINE_ID,
    brief: 'Como podar roseiras no inverno.',
    attachments: [ATTACHMENT],
    // Com o bloco `image`, a saída fixa do plano de imagens vale como o provedor a devolve.
    blockTypes: ['text', 'image'],
    authorId: 12,
    profile: {
      theme_audience: 'Quem cuida de jardim',
      editorial_style: 'Didático',
      visual_style: 'Fotos claras, com luz natural.',
    },
  });
  const started = await startProduction(db, request, { maxAttempts: 3, maxRunning: 2 });
  if (!started.ok) throw new Error('produção não iniciada');
  const productionId = Number(started.productionId);
  const outcomes: string[] = [];
  for (const stage of articlePipeline.stages) {
    outcomes.push(await runStage(deps, { productionId, stage: stage.id }));
  }
  return { productionId, outcomes, sent };
}

/** A execução da etapa de pesquisa da produção. */
async function researchExecution(productionId: number) {
  const [step] = await db
    .select()
    .from(productionSteps)
    .where(
      and(
        eq(productionSteps.productionId, productionId),
        eq(productionSteps.step, RESEARCH_STAGE_ID),
      ),
    );
  const rows = await db
    .select()
    .from(executions)
    .where(eq(executions.stepId, step?.id ?? 0));
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

const toolsOf = (body: Record<string, unknown>) =>
  (body['tools'] as Record<string, unknown>[] | undefined) ?? [];

describe('pesquisa na web pelo OpenRouter', () => {
  it('a research manda só a busca do OpenRouter, com o motor exa, os tetos e os anexos da pauta', async () => {
    const { sent } = await produce();

    const research = sent.filter(({ name }) => name === RESEARCH_RECIPE_ID);
    expect(research).toHaveLength(1);
    const { url, body } = research[0]!;
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(toolsOf(body)).toEqual([
      { type: 'openrouter:web_search', engine: 'exa', max_results: 5, max_uses: 5 },
    ]);
    expect(body).not.toHaveProperty('plugins');
    expect(JSON.stringify(body['messages'])).toContain(ATTACHMENT);
    // As outras etapas não leem a web.
    const others = sent.filter(({ name }) => name !== RESEARCH_RECIPE_ID);
    expect(others.length).toBeGreaterThan(0);
    expect(others.every(({ body: other }) => toolsOf(other).length === 0)).toBe(true);
  });

  it('grava o roteiro e as fontes das anotações, uma vez cada, com o custo das buscas', async () => {
    const { productionId } = await produce();

    const [step] = await db
      .select()
      .from(productionSteps)
      .where(
        and(
          eq(productionSteps.productionId, productionId),
          eq(productionSteps.step, RESEARCH_STAGE_ID),
        ),
      );
    // O endereço que o modelo escreveu no roteiro não entra nas fontes.
    // A etapa grava só o roteiro, sem os endereços que o modelo listou (platform#1303).
    expect(step?.result).toEqual({
      outline: ResearchOutlineSchema.parse(OUTLINE),
      sources: SOURCES,
    });

    // As buscas que o provedor informa no `usage`, somadas ao custo dos tokens.
    const rows = await db
      .select()
      .from(executions)
      .where(eq(executions.stepId, step?.id ?? 0));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      recipeId: RESEARCH_RECIPE_ID,
      outcome: 'succeeded',
      inputTokens: USAGE.inputTokens,
      outputTokens: USAGE.outputTokens,
    });
    const tokens = costUsd(MODEL_ID, USAGE);
    expect(tokens).not.toBeNull();
    expect(SEARCHES * WEB_SEARCH_PRICE_USD.openrouter).toBeCloseTo(0.014, 9);
    // A coluna guarda seis casas decimais: o custo de tokens deste modelo tem mais.
    expect(rows[0]?.costUsd).toBeCloseTo(tokens! + SEARCHES * WEB_SEARCH_PRICE_USD.openrouter, 5);
  });

  it('a produção entrega o artigo, e a consulta das fontes do conteúdo devolve as da pesquisa', async () => {
    const { productionId, outcomes } = await produce();

    expect(outcomes.at(-1)).toBe('completed_production');
    const [production] = await db
      .select()
      .from(productions)
      .where(eq(productions.id, productionId));
    expect(production).toMatchObject({ state: 'completed', contentId: 101 });

    const found = await getContentResearch(db, 'exemplo-a', '101');
    expect(found).toMatchObject({
      ok: true,
      value: { siteId: 'exemplo-a', contentId: 101, sources: SOURCES },
    });
    expect(JSON.stringify(found.ok && found.value.sources)).not.toContain(ONLY_IN_TEXT);
  });
});

// Custo informado pelo OpenRouter (platform#1271): a execução grava o `usage.cost` da resposta no
// lugar do custo de tabela, e o teto de custo por artigo soma a mesma coluna.
describe('custo informado pelo OpenRouter', () => {
  it('a pesquisa grava só o valor informado, sem o preço de tabela dos tokens nem das buscas', async () => {
    const reported = 0.25;
    const { productionId, outcomes } = await produce(reported);

    const execution = await researchExecution(productionId);
    const table = costUsd(MODEL_ID, USAGE)! + SEARCHES * WEB_SEARCH_PRICE_USD.openrouter;
    expect(table).not.toBeCloseTo(reported, 5);
    expect(execution).toMatchObject({ outcome: 'succeeded', costUsd: reported });
    // Abaixo do teto, a produção segue até o fim.
    expect(outcomes.at(-1)).toBe('completed_production');
  });

  it('custo informado acima do teto para a produção antes da etapa seguinte', async () => {
    const reported = DEFAULT_PRODUCTION_COST_CEILING_USD + 0.5;
    const { productionId, outcomes, sent } = await produce(reported);

    expect((await researchExecution(productionId)).costUsd).toBe(reported);
    // Pela tabela, a pesquisa custaria centavos e a produção não pararia.
    expect(costUsd(MODEL_ID, USAGE)! + SEARCHES * WEB_SEARCH_PRICE_USD.openrouter).toBeLessThan(
      DEFAULT_PRODUCTION_COST_CEILING_USD,
    );
    const researchAt = articlePipeline.stages.findIndex(({ id }) => id === RESEARCH_STAGE_ID);
    expect(outcomes[researchAt + 1]).toBe('stopped_cost_ceiling');
    const [production] = await db
      .select()
      .from(productions)
      .where(eq(productions.id, productionId));
    expect(production).toMatchObject({ state: 'stopped', stopReason: 'cost_ceiling' });
    // Nenhuma chamada paga depois da pesquisa.
    expect(sent.at(-1)?.name).toBe(RESEARCH_RECIPE_ID);
  });

  it('a chave do provedor não aparece em linha nenhuma do banco', async () => {
    const { productionId } = await produce(0.25);

    const stored = JSON.stringify({
      executions: await db.select().from(executions),
      steps: await db
        .select()
        .from(productionSteps)
        .where(eq(productionSteps.productionId, productionId)),
    });
    expect(stored).not.toContain(OPENROUTER_KEY);
  });
});
