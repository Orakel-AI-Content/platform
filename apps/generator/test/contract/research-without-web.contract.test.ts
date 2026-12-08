import { readFile } from 'node:fs/promises';
import { ContentSchema } from '@orakel/content-model/v1';
import {
  ProduceArticleRequestSchema,
  RESEARCH_RECIPE_ID,
  WRITE_RECIPE_ID,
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
import { MODEL_CATALOG } from '../../src/llm/catalog.ts';
import { FIXTURE_RECIPE_OUTPUTS } from '../../src/llm/fixture.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { resolveModel, singleModel, type ResolvedModel } from '../../src/llm/model.ts';
import {
  ARTICLE_PIPELINE_ID,
  articlePipeline,
  RESEARCH_STAGE_ID,
} from '../../src/pipelines/article.ts';
import { costUsd } from '../../src/pricing.ts';
import { noStopNotice } from '../../src/productions/notify-stop.ts';
import { runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { getContentResearch } from '../../src/routes/runs.ts';
import { fakeContents, fakeMediaUploads, type ContentsCall } from './fake-contents.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// PROVISÓRIO (platform#1259; sai na workspace#202, pela platform#1264): pesquisa sem web quando o
// provedor do modelo não tem busca no motor. Pipeline do artigo no Postgres de verdade, pelo
// registro real, com o modelo real do `resolveModel` e a API do provedor simulada no `fetch`
// global: a etapa `research` não envia ferramenta, grava o roteiro e a lista de fontes vazia, as
// etapas seguintes aceitam a lista vazia e o artigo é entregue ao Backoffice (simulado).

const BACKOFFICE_URL = 'http://backoffice-web:3000';
const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';
const BRIEF = 'PAUTA-QUE-NAO-VAI-AO-LOG: como podar roseiras no inverno.';
const USAGE = { inputTokens: 40, outputTokens: 9 };

type Inline = { type: string; text?: string; children?: Inline[] };
type WrittenFixture = {
  blocks: { type: string; content: { type: string; children: Inline[] }[] }[];
};

/**
 * A saída fixa da escrita sem o link para a página da busca `fixture`: sem fontes, o modelo não
 * tem o que linkar, e link fora das fontes continua fazendo a etapa `write` falhar.
 */
function writtenWithoutLinks(): unknown {
  const written = FIXTURE_RECIPE_OUTPUTS[WRITE_RECIPE_ID] as WrittenFixture;
  return {
    ...written,
    blocks: written.blocks.map((block) => ({
      ...block,
      content: block.content.map((node) => ({
        ...node,
        children: node.children.flatMap((inline) =>
          inline.type === 'link' ? (inline.children ?? []) : [inline],
        ),
      })),
    })),
  };
}

/** A saída fixa da receita nomeada, como o provedor a devolveria. */
function answerOf(name: string): string {
  return JSON.stringify(
    name === WRITE_RECIPE_ID ? writtenWithoutLinks() : FIXTURE_RECIPE_OUTPUTS[name],
  );
}

type Sent = { name: string; body: Record<string, unknown> };
type Provider = {
  readonly label: string;
  readonly model: () => ResolvedModel;
  readonly key: string;
  /** O nome da saída estruturada que o pedido leva: o id da receita. */
  readonly nameOf: (body: Record<string, unknown>) => string;
  readonly respond: (name: string) => Response;
};

const OPENAI_KEY = 'sk-chave-da-openai-que-nunca-pode-vazar';
const OPENROUTER_KEY = 'sk-or-chave-do-openrouter-que-nunca-pode-vazar';

const PROVIDERS: Provider[] = [
  {
    label: 'OpenAI',
    key: OPENAI_KEY,
    model: () => resolveModel(MODEL_CATALOG.openai[0], { openai: OPENAI_KEY }),
    nameOf: (body) =>
      (body['text'] as { format?: { name?: string } } | undefined)?.format?.name ?? '',
    respond: (name) =>
      Response.json({
        id: 'resp_teste',
        object: 'response',
        created_at: 1_796_000_000,
        status: 'completed',
        model: MODEL_CATALOG.openai[0].slice('openai:'.length),
        output: [
          {
            type: 'message',
            id: 'msg_teste',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: answerOf(name), annotations: [] }],
          },
        ],
        usage: {
          input_tokens: USAGE.inputTokens,
          output_tokens: USAGE.outputTokens,
          total_tokens: USAGE.inputTokens + USAGE.outputTokens,
        },
      }),
  },
  {
    label: 'OpenRouter',
    key: OPENROUTER_KEY,
    model: () => resolveModel(MODEL_CATALOG.openrouter[0], { openrouter: OPENROUTER_KEY }),
    nameOf: (body) =>
      (body['response_format'] as { json_schema?: { name?: string } } | undefined)?.json_schema
        ?.name ?? '',
    respond: (name) =>
      Response.json({
        id: 'gen-1',
        object: 'chat.completion',
        created: 1,
        model: MODEL_CATALOG.openrouter[0].slice('openrouter:'.length),
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: answerOf(name) },
          },
        ],
        usage: {
          prompt_tokens: USAGE.inputTokens,
          completion_tokens: USAGE.outputTokens,
          total_tokens: USAGE.inputTokens + USAGE.outputTokens,
        },
      }),
  },
];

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

describe.each(PROVIDERS)('pesquisa provisória sem web com $label', (provider) => {
  /** Roda o pipeline do artigo inteiro, com a API do provedor simulada e o log capturado. */
  async function produce() {
    const sent: Sent[] = [];
    const api: typeof fetch = (_input, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
        string,
        unknown
      >;
      const name = provider.nameOf(body);
      sent.push({ name, body });
      return Promise.resolve(provider.respond(name));
    };
    vi.stubGlobal('fetch', api);

    const logged: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => logged.push(line) });
    const contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
    const uploads = fakeMediaUploads(BACKOFFICE_URL, GENERATOR_TOKEN);
    const deps: RunStageDeps = {
      db,
      models: singleModel(provider.model()),
      imageModel: fixtureImageModel(),
      log: createExecutionLog(db),
      logger,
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
      brief: BRIEF,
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
    return { productionId, outcomes, sent, logged, contents };
  }

  it('a research não envia ferramenta e grava o roteiro com a lista de fontes vazia', async () => {
    const { productionId, sent } = await produce();

    const research = sent.filter(({ name }) => name === RESEARCH_RECIPE_ID);
    expect(research).toHaveLength(1);
    expect(research[0]?.body).not.toHaveProperty('tools');
    expect(research[0]?.body).not.toHaveProperty('plugins');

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
      outline: FIXTURE_RECIPE_OUTPUTS[RESEARCH_RECIPE_ID],
      sources: [],
      searched: false,
    });

    // Uma execução só, com os tokens do provedor e o custo só dos tokens: nenhuma busca cobrada.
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
    expect(rows[0]?.costUsd).toEqual(costUsd(provider.model().id, USAGE));
  });

  it('a produção segue pelas etapas seguintes e entrega o artigo ao Backoffice', async () => {
    const { productionId, outcomes, sent, contents } = await produce();

    expect(outcomes.slice(0, -1).every((outcome) => outcome === 'completed_stage')).toBe(true);
    expect(outcomes.at(-1)).toBe('completed_production');
    // Nenhuma chamada do pipeline levou ferramenta.
    expect(sent.every(({ body }) => !('tools' in body))).toBe(true);

    const [production] = await db
      .select()
      .from(productions)
      .where(eq(productions.id, productionId));
    expect(production).toMatchObject({ state: 'completed', contentId: 101 });
    expect(contents.calls).toHaveLength(1);
    const { body } = contents.calls[0] as ContentsCall;
    const content = ContentSchema.parse({ id: 101, ...body.content });
    expect(content.kind).toBe('article');
    expect(content.blocks.length).toBeGreaterThan(0);
    expect(body.assessment).toBeDefined();
  });

  it('a consulta das fontes do conteúdo entregue responde com a lista vazia', async () => {
    await produce();

    const found = await getContentResearch(db, 'exemplo-a', '101');

    expect(found).toMatchObject({
      ok: true,
      value: { siteId: 'exemplo-a', contentId: 101, sources: [] },
    });
  });

  it('o log da etapa diz que a pesquisa rodou sem web e por quê, sem conteúdo do pedido', async () => {
    const { productionId, logged } = await produce();

    const lines = logged.map((line) => JSON.parse(line) as Record<string, unknown>);
    const withoutWeb = lines.filter((line) => line['reason'] === 'provider_without_search');
    expect(withoutWeb).toHaveLength(1);
    expect(withoutWeb[0]).toMatchObject({
      productionId,
      stage: RESEARCH_STAGE_ID,
      recipe: RESEARCH_RECIPE_ID,
      provider: provider.model().provider,
      model: provider.model().id,
    });
    expect(String(withoutWeb[0]?.['msg'])).toContain('sem web');
    const all = logged.join('\n');
    expect(all).not.toContain('PAUTA-QUE-NAO-VAI-AO-LOG');
    expect(all).not.toContain(provider.key);
  });
});
