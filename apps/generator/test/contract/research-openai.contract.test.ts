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

// Pesquisa na web pela OpenAI (platform#1263). Pipeline do artigo no Postgres de verdade, pelo
// registro real, com o modelo real do `resolveModel` e a API Responses simulada no `fetch`
// global: a etapa `research` manda só a busca da OpenAI, com o teto único de chamadas, e grava as
// fontes da lista que a ferramenta consultou (`sources`), não das citações do texto.

const BACKOFFICE_URL = 'http://backoffice-web:3000';
const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';
const OPENAI_KEY = 'sk-chave-da-openai-que-nunca-pode-vazar';
const MODEL_ID = 'openai:gpt-6.2-sol';
const ATTACHMENT = 'ANEXO-DA-PAUTA: a poda de inverno vai de junho a agosto.';
const USAGE = { inputTokens: 40, outputTokens: 9 };

/** As fontes da busca simulada (sem título, como a API as dá): a que a escrita fixa linka, repetida. */
const SOURCES = [FIXTURE_PAGE.url, 'https://b.example/inverno', FIXTURE_PAGE.url];

/** Uma busca e uma abertura de página, as duas pela ferramenta `web_search`. */
const WEB_SEARCH_CALLS = [
  {
    type: 'web_search_call',
    id: 'ws_1',
    status: 'completed',
    action: {
      type: 'search',
      queries: ['podar roseiras no inverno'],
      sources: SOURCES.map((url) => ({ type: 'url', url })),
    },
  },
  {
    type: 'web_search_call',
    id: 'ws_2',
    status: 'completed',
    action: { type: 'open_page', url: FIXTURE_PAGE.url },
  },
];

type Sent = { name: string; body: Record<string, unknown> };

/** Resposta da API Responses com a saída fixa da receita; a pesquisa traz as chamadas da busca. */
function respond(name: string): Response {
  const answer = {
    type: 'message',
    id: 'msg_teste',
    role: 'assistant',
    status: 'completed',
    content: [
      {
        type: 'output_text',
        text: JSON.stringify(FIXTURE_RECIPE_OUTPUTS[name]),
        // Citação no texto que não está nas fontes: não pode virar fonte.
        annotations:
          name === RESEARCH_RECIPE_ID
            ? [
                {
                  type: 'url_citation',
                  url: 'https://citada.example/so-no-texto',
                  title: 'Só citada',
                  start_index: 0,
                  end_index: 1,
                },
              ]
            : [],
      },
    ],
  };
  return Response.json({
    id: 'resp_teste',
    object: 'response',
    created_at: 1_796_000_000,
    status: 'completed',
    model: MODEL_ID.slice('openai:'.length),
    output: name === RESEARCH_RECIPE_ID ? [...WEB_SEARCH_CALLS, answer] : [answer],
    usage: {
      input_tokens: USAGE.inputTokens,
      output_tokens: USAGE.outputTokens,
      total_tokens: USAGE.inputTokens + USAGE.outputTokens,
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

/** Roda o pipeline do artigo inteiro, com a API da OpenAI simulada. */
async function produce() {
  const sent: Sent[] = [];
  const api: typeof fetch = (_input, init) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
      string,
      unknown
    >;
    const name = (body['text'] as { format?: { name?: string } } | undefined)?.format?.name ?? '';
    sent.push({ name, body });
    return Promise.resolve(respond(name));
  };
  vi.stubGlobal('fetch', api);

  const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
  const uploads = fakeMediaUploads(BACKOFFICE_URL, GENERATOR_TOKEN);
  const deps: RunStageDeps = {
    db,
    models: singleModel(resolveModel(MODEL_ID, { openai: OPENAI_KEY })),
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

const toolsOf = (body: Record<string, unknown>) =>
  (body['tools'] as { type: string }[] | undefined) ?? [];

describe('pesquisa na web pela OpenAI', () => {
  it('a research manda só a busca da OpenAI, com o teto de 15 chamadas e os anexos da pauta', async () => {
    const { sent } = await produce();

    const research = sent.filter(({ name }) => name === RESEARCH_RECIPE_ID);
    expect(research).toHaveLength(1);
    const body = research[0]!.body;
    expect(toolsOf(body).map(({ type }) => type)).toEqual(['web_search']);
    expect(body['max_tool_calls']).toBe(15);
    expect(JSON.stringify(body['input'])).toContain(ATTACHMENT);
    // As outras etapas não leem a web.
    const others = sent.filter(({ name }) => name !== RESEARCH_RECIPE_ID);
    expect(others.length).toBeGreaterThan(0);
    expect(others.every(({ body: other }) => toolsOf(other).length === 0)).toBe(true);
  });

  it('grava o roteiro e as fontes consultadas, uma vez cada, com o custo das buscas', async () => {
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
    expect(step?.result).toEqual({
      // A etapa grava só o roteiro, sem os endereços que o modelo listou (platform#1303).
      outline: ResearchOutlineSchema.parse(FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID]),
      sources: [
        { url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.url },
        { url: 'https://b.example/inverno', title: 'https://b.example/inverno' },
      ],
    });

    // Uma busca cobrada (abrir página não é), somada ao custo dos tokens.
    const rows = await db
      .select()
      .from(executions)
      .where(eq(executions.stepId, step?.id ?? 0));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ recipeId: RESEARCH_RECIPE_ID, outcome: 'succeeded' });
    const tokens = costUsd(MODEL_ID, USAGE);
    expect(tokens).not.toBeNull();
    expect(rows[0]?.costUsd).toBeCloseTo(tokens! + WEB_SEARCH_PRICE_USD.openai, 9);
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
      value: {
        siteId: 'exemplo-a',
        contentId: 101,
        sources: [
          { url: FIXTURE_PAGE.url, title: FIXTURE_PAGE.url },
          { url: 'https://b.example/inverno', title: 'https://b.example/inverno' },
        ],
      },
    });
    expect(JSON.stringify(found)).not.toContain('citada.example');
  });
});
