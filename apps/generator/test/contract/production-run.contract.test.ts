import { readFile } from 'node:fs/promises';
import { ContentSchema } from '@orakel/content-model/v1';
import { EXAMPLE_RECIPE_ID, ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { asc, eq } from 'drizzle-orm';
import pino from 'pino';
import { EventEmitter } from 'node:events';

import type { Job, WorkerEvents } from 'graphile-worker';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { slackWebhook } from '@orakel/monitoring/slack';

import { createContentDeliverer } from '../../src/backoffice/contents.ts';
import { createPublishedReader, type ReadPublished } from '../../src/backoffice/published.ts';
import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { executions, productionSteps, productions } from '../../src/db/schema.ts';
import { DEFAULT_PRODUCTION_COST_CEILING_USD } from '../../src/env.ts';
import { createExecutionLog, type ExecutionLog } from '../../src/executions.ts';
import {
  migrateQueue,
  QUEUE_SCHEMA,
  startQueueRunner,
  type QueueRunner,
} from '../../src/jobs/runner.ts';
import { generatorTasks } from '../../src/jobs/task-list.ts';
import { FIXTURE_RECIPE_OUTPUTS, fixtureModel } from '../../src/llm/fixture.ts';
import {
  resolveModel,
  settingsModels,
  singleModel,
  type ResolvedModel,
} from '../../src/llm/model.ts';
import { createSettingsStore } from '../../src/settings.ts';
import { EXAMPLE_PIPELINE_ID } from '../../src/pipelines/example.ts';
import { createStopNotifier, type StoppedProduction } from '../../src/productions/notify-stop.ts';
import { RUN_STAGE_TASK } from '../../src/productions/queue.ts';
import { deliveryKeyOf, runStage, type RunStageDeps } from '../../src/productions/run-stage.ts';
import { startProduction } from '../../src/productions/start.ts';
import { stopProductionsOnExhaustion } from '../../src/productions/stop.ts';
import { fakeContents, type FakeContents } from './fake-contents.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';
import { fixtureImageModel } from '../../src/llm/image-fixture.ts';
import { singleImageModel } from '../../src/llm/image.ts';

// Produção em etapas (platform#1067) no Postgres de verdade, com a fila do motor
// (generator_worker) e o modelo fixture: o pipeline de exemplo de ponta a ponta, a etapa já
// concluída que não roda de novo, a conclusão e o enfileiramento na mesma transação, a chamada
// paga sempre registrada e ligada à etapa e a leitura do publicado (platform#1073), com o
// Backoffice simulado por um fetch falso. O limite de tentativas por etapa (platform#1069): a
// falha repetida pela fila até o `max_attempts` e a parada com `attempts_exhausted`. O teto de
// custo por artigo (platform#1071) e a entrega do artigo "em revisão" pela rota interna de
// conteúdos, com a chave da produção (platform#1074).

const logger = pino({ level: 'silent' });
const MAX_ATTEMPTS = 3;
const BACKOFFICE_URL = 'http://backoffice-web:3000';
const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';
const published = await readFile(
  new URL(import.meta.resolve('@orakel/content-model/fixtures/v1/exemplo-a.ndjson')),
  'utf8',
);
const { end: publishedEnd } = await createPublishedReader({
  baseUrl: BACKOFFICE_URL,
  token: GENERATOR_TOKEN,
  fetch: () => Promise.resolve(new Response(published)),
})('exemplo-a');
const publishedCounts = publishedEnd.counts;

let temp: TempDatabase;
let db: Db;
let model: ReturnType<typeof fixtureModel>;
let log: ExecutionLog;
let queue: QueueRunner | undefined;
/** URLs que o Backoffice falso recebeu. */
let reads: string[];
let readPublished: ReadPublished;
/** Rota interna de conteúdos falsa: cria na primeira entrega da chave, devolve na repetição. */
let contents: FakeContents;
/** Avisos de parada (platform#1093) recebidos no teste. */
let notices: StoppedProduction[];
const notifyStop = (stopped: StoppedProduction) => {
  notices.push(stopped);
  return Promise.resolve();
};
beforeEach(async () => {
  notices = [];
  reads = [];
  contents = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN);
  readPublished = createPublishedReader({
    baseUrl: BACKOFFICE_URL,
    token: GENERATOR_TOKEN,
    fetch: (input) => {
      reads.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return Promise.resolve(new Response(published));
    },
  });
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  await migrateQueue(temp.pool, logger);
  model = fixtureModel();
  log = createExecutionLog(db);
});
afterEach(async () => {
  await queue?.stop();
  queue = undefined;
  await temp.drop();
});

const request = ProduceArticleRequestSchema.parse({
  siteId: 'jardim',
  pipelineId: EXAMPLE_PIPELINE_ID,
  brief: 'Como podar roseiras no inverno.',
  attachments: ['Ficha da roseira.'],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
  extraInstructions: 'Tom leve.',
});

function deps(overrides: Partial<RunStageDeps> = {}): RunStageDeps {
  return {
    db,
    models: singleModel({ id: 'fixture', provider: 'fixture', languageModel: model }),
    imageModels: singleImageModel(fixtureImageModel()),
    log,
    logger,
    maxAttempts: MAX_ATTEMPTS,
    readPublished,
    deliverContent: contents.deliverContent,
    deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
    storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
    costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
    bodyImagesMax: 2,
    maxRunning: 2,
    notifyStop,
    ...overrides,
  };
}

async function start(): Promise<number> {
  const started = await startProduction(db, request, { maxAttempts: MAX_ATTEMPTS, maxRunning: 2 });
  if (!started.ok) throw new Error('produção não iniciada');
  return Number(started.productionId);
}

async function production(id: number) {
  const [row] = await db.select().from(productions).where(eq(productions.id, id));
  if (row === undefined) throw new Error(`produção ${String(id)} ausente`);
  return row;
}

async function steps(id: number) {
  return db
    .select()
    .from(productionSteps)
    .where(eq(productionSteps.productionId, id))
    .orderBy(asc(productionSteps.id));
}

/** Jobs pendentes da fila do motor: task, fila, chave e payload. */
async function jobs() {
  const { rows } = await temp.pool.query<{
    task: string;
    queue: string | null;
    key: string | null;
    payload: unknown;
    maxAttempts: number;
  }>(
    `select t.identifier as task, q.queue_name as queue, j.key, j.payload,
            j.max_attempts as "maxAttempts"
       from "${QUEUE_SCHEMA}"._private_jobs j
       join "${QUEUE_SCHEMA}"._private_tasks t on t.id = j.task_id
       left join "${QUEUE_SCHEMA}"._private_job_queues q on q.id = j.job_queue_id
      order by j.id`,
  );
  return rows;
}

const introText = (FIXTURE_RECIPE_OUTPUTS[EXAMPLE_RECIPE_ID] as { text: string }).text;

describe('iniciar produção', () => {
  it('grava a produção em curso e enfileira a primeira etapa na fila dela', async () => {
    const started = await startProduction(db, request, {
      maxAttempts: MAX_ATTEMPTS,
      maxRunning: 2,
    });
    if (!started.ok) throw new Error('produção não iniciada');
    expect(started.productionId).toMatch(/^[1-9]\d*$/);
    const id = Number(started.productionId);

    expect(await production(id)).toMatchObject({
      siteId: 'jardim',
      pipeline: EXAMPLE_PIPELINE_ID,
      request,
      state: 'running',
      stopReason: null,
      finishedAt: null,
    });
    expect(await jobs()).toEqual([
      {
        task: RUN_STAGE_TASK,
        queue: `production:${String(id)}`,
        key: `production:${String(id)}:brief`,
        payload: { productionId: id, stage: 'brief' },
        maxAttempts: MAX_ATTEMPTS,
      },
    ]);
  });

  it('recusa pipeline desconhecido sem gravar produção nem job', async () => {
    const started = await startProduction(
      db,
      { ...request, pipelineId: 'nao-existe' },
      { maxAttempts: MAX_ATTEMPTS, maxRunning: 2 },
    );
    expect(started).toEqual({ ok: false, code: 'unknown_pipeline', pipelineId: 'nao-existe' });
    expect(await db.select().from(productions)).toEqual([]);
    expect(await jobs()).toEqual([]);
  });

  it('não grava a produção se o enfileiramento falhar', async () => {
    const failing = () => Promise.reject(new Error('fila fora do ar'));
    await expect(
      startProduction(db, request, { maxAttempts: MAX_ATTEMPTS, maxRunning: 2, enqueue: failing }),
    ).rejects.toThrow('fila fora');
    expect(await db.select().from(productions)).toEqual([]);
  });
});

describe('produção em etapas', () => {
  it('roda o pipeline de exemplo pela fila, da primeira à última etapa, e conclui', async () => {
    queue = startQueueRunner({
      pool: temp.pool,
      taskList: generatorTasks({
        logger,
        db,
        models: deps().models,
        imageModels: deps().imageModels,
        log,
        stallMinutes: 60,
        maxAttempts: MAX_ATTEMPTS,
        readPublished,
        deliverContent: contents.deliverContent,
        deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
        storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
        costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
        bodyImagesMax: 2,
        maxRunning: 2,
        notifyStop,
        heartbeatBaseUrl: undefined,
      }),
      logger,
    });
    const id = await start();

    await expect
      .poll(async () => (await production(id)).state, { timeout: 15_000 })
      .toBe('completed');

    const done = await steps(id);
    expect(done.map((step) => [step.step, step.attempts, step.finishedAt !== null])).toEqual([
      ['brief', 1, true],
      ['published', 1, true],
      ['intro', 1, true],
      ['assemble', 1, true],
      ['deliver', 1, true],
    ]);
    // Cada etapa recebeu o pedido e os resultados das anteriores: assemble junta brief e intro.
    expect(done.map((step) => step.result)).toEqual([
      { brief: request.brief, attachments: 1 },
      { site: 'exemplo-a', counts: publishedCounts },
      { text: introText },
      { brief: request.brief, intro: introText },
      { contentId: 101 },
    ]);
    expect((await production(id)).finishedAt).not.toBeNull();

    // O artigo foi entregue uma vez, com a chave da produção, e a produção guarda o id dele.
    expect(await production(id)).toMatchObject({ state: 'completed', contentId: 101 });
    expect(contents.calls).toHaveLength(1);
    const [delivered] = contents.calls;
    expect(delivered).toMatchObject({
      method: 'POST',
      url: `${BACKOFFICE_URL}/api/internal/v1/contents`,
      authorization: `Bearer ${GENERATOR_TOKEN}`,
      body: { siteId: 'jardim', deliveryKey: deliveryKeyOf(id) },
    });
    expect(delivered?.body).not.toHaveProperty('assessment');
    expect(
      ContentSchema.safeParse({ ...delivered?.body.content, id: 1 }).error?.issues,
    ).toBeUndefined();

    // A única chamada paga, a da intro, ficou registrada e ligada à etapa.
    const paid = await db.select().from(executions);
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({
      stepId: done[2]?.id,
      siteId: 'jardim',
      recipeId: EXAMPLE_RECIPE_ID,
      outcome: 'succeeded',
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    await expect.poll(jobs).toEqual([]);

    // Ao Backoffice, só a leitura do site do pedido (GET) e a criação "em revisão": nenhuma rota de
    // aprovação ou publicação. O token não ficou em linha nenhuma do banco.
    expect(reads).toEqual([`${BACKOFFICE_URL}/api/export/v1/sites/jardim/snapshot`]);
    expect(contents.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST ${BACKOFFICE_URL}/api/internal/v1/contents`,
    ]);
    const rows = JSON.stringify([await production(id), done, paid]);
    expect(rows).not.toContain(GENERATOR_TOKEN);
  });

  it('Backoffice fora do ar na leitura falha a etapa, sem concluir nem enfileirar a seguinte', async () => {
    const id = await start();
    await runStage(deps(), { productionId: id, stage: 'brief' });
    const offline = createPublishedReader({
      baseUrl: BACKOFFICE_URL,
      token: GENERATOR_TOKEN,
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });

    const failed = runStage(deps({ readPublished: offline }), {
      productionId: id,
      stage: 'published',
    });
    await expect(failed).rejects.toThrow(/network/);
    await expect(failed).rejects.not.toThrow(GENERATOR_TOKEN);
    expect((await steps(id))[1]).toMatchObject({
      step: 'published',
      attempts: 1,
      result: null,
      finishedAt: null,
    });
    expect((await jobs()).map((job) => job.key)).not.toContain(`production:${String(id)}:intro`);

    // Com o Backoffice de volta, a nova tentativa conclui a etapa.
    expect(await runStage(deps(), { productionId: id, stage: 'published' })).toBe(
      'completed_stage',
    );
    expect((await steps(id))[1]).toMatchObject({ step: 'published', attempts: 2 });
  });

  it('executar de novo o job de uma etapa concluída não roda a etapa nem abre execução', async () => {
    const id = await start();
    expect(await runStage(deps(), { productionId: id, stage: 'brief' })).toBe('completed_stage');
    expect(await runStage(deps(), { productionId: id, stage: 'intro' })).toBe('completed_stage');
    const before = await steps(id);

    expect(await runStage(deps(), { productionId: id, stage: 'intro' })).toBe(
      'skipped_finished_stage',
    );
    expect(await runStage(deps(), { productionId: id, stage: 'brief' })).toBe(
      'skipped_finished_stage',
    );

    expect(await steps(id)).toEqual(before);
    expect(await db.select().from(executions)).toHaveLength(1);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it('conclusão e enfileiramento na mesma transação: falhou o job seguinte, a etapa não conclui', async () => {
    const id = await start();
    const { progressedAt } = await production(id);
    const failing = () => Promise.reject(new Error('fila fora do ar'));

    await expect(
      runStage(deps({ enqueue: failing }), { productionId: id, stage: 'brief' }),
    ).rejects.toThrow('fila fora do ar');
    expect(await steps(id)).toMatchObject([
      { step: 'brief', attempts: 1, result: null, finishedAt: null },
    ]);
    expect((await production(id)).progressedAt).toEqual(progressedAt);
    expect((await jobs()).map((job) => job.key)).toEqual([`production:${String(id)}:brief`]);

    // A nova tentativa conclui a etapa e enfileira a seguinte, juntas.
    expect(await runStage(deps(), { productionId: id, stage: 'brief' })).toBe('completed_stage');
    expect(await steps(id)).toMatchObject([{ step: 'brief', attempts: 2 }]);
    expect((await steps(id))[0]?.finishedAt).not.toBeNull();
    expect((await jobs()).map((job) => job.key)).toEqual([
      `production:${String(id)}:brief`,
      `production:${String(id)}:published`,
    ]);
  });

  it('sem a execução aberta, a etapa paga não chama o modelo nem conclui', async () => {
    const id = await start();
    await runStage(deps(), { productionId: id, stage: 'brief' });
    const closed: ExecutionLog = {
      open: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5432')),
      close: (id, execution) => log.close(id, execution),
    };

    await expect(
      runStage(deps({ log: closed }), { productionId: id, stage: 'intro' }),
    ).rejects.toThrow('Não foi possível registrar a execução');
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await db.select().from(executions)).toEqual([]);
    expect((await steps(id))[1]).toMatchObject({ step: 'intro', result: null, finishedAt: null });
  });

  it('a última etapa fecha a produção; job de produção encerrada não roda nada', async () => {
    const id = await start();
    for (const stage of ['brief', 'intro', 'assemble']) {
      await runStage(deps(), { productionId: id, stage });
    }
    expect(await runStage(deps(), { productionId: id, stage: 'deliver' })).toBe(
      'completed_production',
    );
    expect(await production(id)).toMatchObject({ state: 'completed', contentId: 101 });

    expect(await runStage(deps(), { productionId: id, stage: 'deliver' })).toBe(
      'skipped_inactive_production',
    );
    expect(await steps(id)).toHaveLength(4);
    expect(contents.calls).toHaveLength(1);
  });
});

describe('configuração do provedor de IA em vigor (platform#1252)', () => {
  const INSTALLATION = 'anthropic:claude-haiku-5-5';
  const SONNET = 'anthropic:claude-sonnet-5-5';

  /** Modelo de teste que responde como o fixture e se identifica com o id pedido. */
  function named(id: string): ResolvedModel & { calls: () => number } {
    const base = fixtureModel();
    const modelId = id.replace('anthropic:', '');
    const languageModel = new MockLanguageModelV4({
      provider: 'anthropic.messages',
      modelId,
      doGenerate: async (options) => ({
        ...(await base.doGenerate(options)),
        response: { modelId },
      }),
    });
    return {
      id,
      provider: 'anthropic',
      languageModel,
      calls: () => languageModel.doGenerateCalls.length,
    };
  }

  async function paid() {
    return db.select().from(executions).orderBy(asc(executions.id));
  }

  it('a etapa que começa depois da troca usa o modelo novo; as concluídas não rodam de novo', async () => {
    const store = createSettingsStore(db);
    const created: ResolvedModel[] = [];
    const models = settingsModels(store, singleModel(named(INSTALLATION)), (id) => {
      const model = named(id);
      created.push(model);
      return model;
    });
    const run = (productionId: number, stage: string) =>
      runStage(deps({ models }), { productionId, stage });

    // Duas produções em curso antes da troca: a primeira já passou da etapa paga, a segunda não.
    const first = await start();
    const second = await start();
    for (const stage of ['brief', 'published', 'intro']) {
      expect(await run(first, stage)).toBe('completed_stage');
    }
    for (const stage of ['brief', 'published']) {
      expect(await run(second, stage)).toBe('completed_stage');
    }
    expect((await paid()).map((row) => row.model)).toEqual([INSTALLATION]);
    const firstBefore = await steps(first);
    const secondBefore = await steps(second);

    await store.save({
      provider: 'anthropic',
      defaultModel: SONNET,
      recipeModels: {},
      savedBy: 'admin@exemplo.com',
      savedAt: new Date(),
    });

    // A etapa paga da segunda começa depois da troca: registra o modelo novo.
    expect(await run(second, 'intro')).toBe('completed_stage');
    const after = await paid();
    expect(after.map((row) => row.model)).toEqual([INSTALLATION, SONNET]);
    expect(after[1]).toMatchObject({ stepId: (await steps(second))[2]?.id, outcome: 'succeeded' });
    expect(created.map((model) => model.id)).toEqual([SONNET]);

    // Nada do que já estava concluído rodou de novo, nem ao repetir o job.
    expect(await run(first, 'intro')).toBe('skipped_finished_stage');
    expect(await run(second, 'brief')).toBe('skipped_finished_stage');
    expect(await steps(first)).toEqual(firstBefore);
    expect((await steps(second)).slice(0, 2)).toEqual(secondBefore);
    expect(await paid()).toHaveLength(2);

    // A primeira segue do ponto em que estava, sem outra chamada paga.
    expect(await run(first, 'assemble')).toBe('completed_stage');
    expect(await paid()).toHaveLength(2);
  });

  it('troca de Anthropic para OpenRouter com produção em curso: a etapa seguinte registra o OpenRouter e nada concluído roda de novo (platform#1257)', async () => {
    const OPENROUTER = 'openrouter:fornecedor/modelo-x:variante';
    const KEY = 'sk-or-chave-do-openrouter-que-nunca-pode-vazar';
    /** A API do OpenRouter simulada: responde a saída fixa da receita, com o modelo pedido. */
    const requested: unknown[] = [];
    const openRouterApi: typeof fetch = (_input, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        model: string;
        response_format?: { json_schema?: { name?: string } };
      };
      requested.push(body.model);
      const output = FIXTURE_RECIPE_OUTPUTS[body.response_format?.json_schema?.name ?? ''];
      return Promise.resolve(
        Response.json({
          id: 'gen-1',
          object: 'chat.completion',
          created: 1,
          model: body.model,
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(output) },
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 9, total_tokens: 49 },
        }),
      );
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = openRouterApi;
    try {
      const store = createSettingsStore(db);
      const installation = named(INSTALLATION);
      // O modelo salvo sai do `resolveModel` de verdade, com a chave do OpenRouter.
      const models = settingsModels(store, singleModel(installation), (id) =>
        resolveModel(id, { openrouter: KEY }),
      );
      const run = (productionId: number, stage: string) =>
        runStage(deps({ models }), { productionId, stage });

      // Duas produções em curso na Anthropic: a primeira já passou da etapa paga, a segunda não.
      const first = await start();
      const second = await start();
      for (const stage of ['brief', 'published', 'intro']) {
        expect(await run(first, stage)).toBe('completed_stage');
      }
      for (const stage of ['brief', 'published']) {
        expect(await run(second, stage)).toBe('completed_stage');
      }
      expect((await paid()).map((row) => row.model)).toEqual([INSTALLATION]);
      const firstBefore = await steps(first);
      const secondBefore = await steps(second);
      const paidBefore = await paid();

      await store.save({
        provider: 'openrouter',
        defaultModel: OPENROUTER,
        recipeModels: {},
        savedBy: 'admin@exemplo.com',
        savedAt: new Date(),
      });

      // A etapa paga da segunda começa depois da troca: registra o OpenRouter, com o modelo
      // inteiro, os tokens do provedor e o custo desconhecido (sem preço cadastrado).
      expect(await run(second, 'intro')).toBe('completed_stage');
      const after = await paid();
      expect(after.map((row) => row.model)).toEqual([INSTALLATION, OPENROUTER]);
      expect(after[1]).toMatchObject({
        stepId: (await steps(second))[2]?.id,
        outcome: 'succeeded',
        inputTokens: 40,
        outputTokens: 9,
        costUsd: null,
      });
      expect(requested).toEqual(['fornecedor/modelo-x:variante']);
      expect(installation.calls()).toBe(1);

      // Nada do que já estava concluído rodou de novo nem ganhou execução nova.
      expect(await run(first, 'intro')).toBe('skipped_finished_stage');
      expect(await run(second, 'brief')).toBe('skipped_finished_stage');
      expect(await run(second, 'published')).toBe('skipped_finished_stage');
      expect(await steps(first)).toEqual(firstBefore);
      expect((await steps(second)).slice(0, 2)).toEqual(secondBefore);
      expect((await paid()).slice(0, 1)).toEqual(paidBefore);
      expect(await paid()).toHaveLength(2);

      // A primeira segue do ponto em que estava, sem outra chamada paga.
      expect(await run(first, 'assemble')).toBe('completed_stage');
      expect(await paid()).toHaveLength(2);
      expect(requested).toHaveLength(1);
      expect(JSON.stringify([await paid(), await steps(first), await steps(second)])).not.toContain(
        KEY,
      );
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('sem configuração salva, a etapa registra o modelo da instalação', async () => {
    const installation = named(INSTALLATION);
    const models = settingsModels(createSettingsStore(db), singleModel(installation), () => {
      throw new Error('nada salvo: não há modelo a resolver');
    });
    const id = await start();
    await runStage(deps({ models }), { productionId: id, stage: 'brief' });

    expect(await runStage(deps({ models }), { productionId: id, stage: 'intro' })).toBe(
      'completed_stage',
    );
    expect((await paid()).map((row) => row.model)).toEqual([INSTALLATION]);
    expect(installation.calls()).toBe(1);
  });

  it('configuração ilegível: a etapa falha sem chamar o modelo nem abrir execução, e a repetição conclui', async () => {
    const installation = named(INSTALLATION);
    let failing = true;
    const store = createSettingsStore(db);
    const models = settingsModels(
      {
        read: () =>
          failing ? Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5432')) : store.read(),
      },
      singleModel(installation),
      named,
    );
    const id = await start();
    await runStage(deps({ models }), { productionId: id, stage: 'brief' });

    await expect(runStage(deps({ models }), { productionId: id, stage: 'intro' })).rejects.toThrow(
      'Não foi possível ler a configuração do provedor de IA',
    );
    expect(installation.calls()).toBe(0);
    expect(await paid()).toEqual([]);
    expect((await steps(id))[1]).toMatchObject({ step: 'intro', result: null, finishedAt: null });

    // A fila repete a tentativa, que lê a configuração de novo.
    failing = false;
    expect(await runStage(deps({ models }), { productionId: id, stage: 'intro' })).toBe(
      'completed_stage',
    );
    expect(await paid()).toHaveLength(1);
  });

  it('provedor em vigor sem chave: a etapa falha com o erro que o nomeia e a execução fica registrada como falha, sem custo', async () => {
    const OTHER_KEYS = {
      openai: 'sk-chave-da-openai-que-nunca-pode-vazar',
      openrouter: 'sk-or-chave-do-openrouter-que-nunca-pode-vazar',
    };
    const ANTHROPIC_KEY = 'sk-ant-chave-da-anthropic-que-nunca-pode-vazar';
    const installation = named(INSTALLATION);
    const created: (ResolvedModel & { calls: () => number })[] = [];
    const keys: { anthropic?: string; openai: string; openrouter: string } = { ...OTHER_KEYS };
    const store = createSettingsStore(db);
    const models = settingsModels(store, singleModel(installation), (id) => {
      // A regra de verdade decide se há chave; o modelo de teste responde no lugar do provedor.
      resolveModel(id, keys);
      const model = named(id);
      created.push(model);
      return model;
    });
    await store.save({
      provider: 'anthropic',
      defaultModel: SONNET,
      recipeModels: {},
      savedBy: 'admin@exemplo.com',
      savedAt: new Date(),
    });
    const id = await start();
    await runStage(deps({ models }), { productionId: id, stage: 'brief' });

    await expect(runStage(deps({ models }), { productionId: id, stage: 'intro' })).rejects.toThrow(
      /anthropic/,
    );
    expect(installation.calls()).toBe(0);
    expect(created).toEqual([]);
    const failed = await paid();
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      model: SONNET,
      outcome: 'failed',
      failureReason: 'provider_key_missing',
      costUsd: null,
      inputTokens: null,
      outputTokens: null,
    });
    expect((await steps(id))[1]).toMatchObject({ step: 'intro', result: null, finishedAt: null });
    const written = JSON.stringify([failed, await steps(id)]);
    for (const key of Object.values(OTHER_KEYS)) expect(written).not.toContain(key);

    // A chave volta ao ambiente e a fila repete a tentativa.
    keys.anthropic = ANTHROPIC_KEY;
    expect(await runStage(deps({ models }), { productionId: id, stage: 'intro' })).toBe(
      'completed_stage',
    );
    const after = await paid();
    expect(after.map((row) => row.outcome)).toEqual(['failed', 'succeeded']);
    expect(JSON.stringify(after)).not.toContain(ANTHROPIC_KEY);
  });
});

/** Roda as etapas anteriores à entrega. */
async function untilDeliver(id: number) {
  for (const stage of ['brief', 'published', 'intro', 'assemble']) {
    expect(await runStage(deps(), { productionId: id, stage })).toBe('completed_stage');
  }
}

describe('entrega do artigo em revisão', () => {
  it('queda entre o 201 e a gravação da etapa: a repetição manda a mesma chave e não cria outro conteúdo', async () => {
    const id = await start();
    await untilDeliver(id);
    // O Backoffice cria o conteúdo (201) e o motor cai antes de gravar a etapa.
    const crashing: RunStageDeps['deliverContent'] = async (delivery) => {
      await contents.deliverContent(delivery);
      throw new Error('motor caiu depois do 201');
    };

    await expect(
      runStage(deps({ deliverContent: crashing }), { productionId: id, stage: 'deliver' }),
    ).rejects.toThrow('motor caiu');
    expect(await production(id)).toMatchObject({ state: 'running', contentId: null });
    expect((await steps(id))[4]).toMatchObject({ step: 'deliver', attempts: 1, finishedAt: null });

    // A nova tentativa recebe 200 com o mesmo conteúdo e conclui a produção com o id dele.
    expect(await runStage(deps(), { productionId: id, stage: 'deliver' })).toBe(
      'completed_production',
    );
    expect(contents.calls.map((call) => call.body.deliveryKey)).toEqual([
      deliveryKeyOf(id),
      deliveryKeyOf(id),
    ]);
    expect(contents.created.size).toBe(1);
    expect(await production(id)).toMatchObject({ state: 'completed', contentId: 101 });
    expect((await steps(id))[4]).toMatchObject({
      step: 'deliver',
      attempts: 2,
      result: { contentId: 101 },
    });
  });

  it('duas produções do mesmo site entregam dois conteúdos, com chaves diferentes', async () => {
    const first = await start();
    const second = await start();
    for (const id of [first, second]) {
      await untilDeliver(id);
      await runStage(deps(), { productionId: id, stage: 'deliver' });
    }
    expect((await production(first)).contentId).toBe(101);
    expect((await production(second)).contentId).toBe(102);
    expect(contents.calls.map((call) => call.body.content.slug)).toEqual([
      `exemplo-producao-${String(first)}`,
      `exemplo-producao-${String(second)}`,
    ]);
  });

  it.each([
    ['conteúdo inválido', 422, 'Conteúdo inválido'],
    ['site inexistente', 404, 'Site não encontrado'],
  ])(
    '%s: a etapa falha com o motivo, sem token nem artigo, e a produção não conclui',
    async (_, status, title) => {
      const refusing = fakeContents(BACKOFFICE_URL, GENERATOR_TOKEN, () =>
        Response.json(
          { title, issues: [{ code: 'schema.too_small', message: introText, path: [] }] },
          { status },
        ),
      );
      const id = await start();
      await untilDeliver(id);

      const failed = runStage(deps({ deliverContent: refusing.deliverContent }), {
        productionId: id,
        stage: 'deliver',
      });
      await expect(failed).rejects.toThrow(new RegExp(`\\(${String(status)}\\): ${title}`));
      const message = await failed.catch((error: unknown) => (error as Error).message);
      expect(message).not.toContain(GENERATOR_TOKEN);
      expect(message).not.toContain(introText);
      expect(await production(id)).toMatchObject({ state: 'running', contentId: null });
      expect((await steps(id))[4]).toMatchObject({
        step: 'deliver',
        result: null,
        finishedAt: null,
      });
    },
  );

  it('Backoffice fora do ar na entrega falha a etapa, sem o token', async () => {
    const id = await start();
    await untilDeliver(id);
    const offline = createContentDeliverer({
      baseUrl: BACKOFFICE_URL,
      token: GENERATOR_TOKEN,
      fetch: () => Promise.reject(new TypeError(`fetch failed ${GENERATOR_TOKEN}`)),
    });

    const failed = runStage(deps({ deliverContent: offline }), {
      productionId: id,
      stage: 'deliver',
    });
    await expect(failed).rejects.toThrow(/inacessível \(rede\)/);
    await expect(failed).rejects.not.toThrow(GENERATOR_TOKEN);
    expect(await production(id)).toMatchObject({ state: 'running', contentId: null });
  });
});

/** Modelo que o provedor recusa (529) nas `failures` primeiras chamadas; depois, o fixture. */
function flakyModel(failures: number) {
  const base = fixtureModel();
  let calls = 0;
  return new MockLanguageModelV4({
    provider: 'fixture',
    modelId: 'fixture',
    doGenerate: (options) => {
      calls += 1;
      if (calls <= failures) {
        const overloaded = new APICallError({
          message: 'Overloaded',
          url: 'https://provedor.test/v1/messages',
          requestBodyValues: {},
          statusCode: 529,
        });
        return Promise.reject(overloaded);
      }
      return base.doGenerate(options);
    },
  });
}

/** Fila do motor com o modelo dado, o limite dado e a parada por tentativas esgotadas. */
function startQueue(languageModel: MockLanguageModelV4, maxAttempts: number): void {
  const models = singleModel({ id: 'fixture', provider: 'fixture', languageModel });
  queue = startQueueRunner({
    pool: temp.pool,
    taskList: generatorTasks({
      logger,
      db,
      models,
      imageModels: singleImageModel(fixtureImageModel()),
      log,
      maxAttempts,
      maxRunning: 2,
      costCeilingUsd: DEFAULT_PRODUCTION_COST_CEILING_USD,
      bodyImagesMax: 2,
      readPublished,
      deliverContent: contents.deliverContent,
      deliverVersion: () => Promise.reject(new Error('entrega de versão inesperada')),
      storeImage: () => Promise.reject(new Error('guarda de imagem inesperada')),
      stallMinutes: 60,
      notifyStop,
      heartbeatBaseUrl: undefined,
    }),
    logger,
    onEvents: (events) =>
      stopProductionsOnExhaustion(events, {
        db,
        logger,
        admit: { maxAttempts, maxRunning: 2 },
        notifyStop,
      }),
  });
}

async function startWith(maxAttempts: number): Promise<number> {
  const started = await startProduction(db, request, { maxAttempts, maxRunning: 2 });
  if (!started.ok) throw new Error('produção não iniciada');
  return Number(started.productionId);
}

// O backoff do Graphile entre tentativas é de exp(n) segundos: ~3 s depois da primeira falha.
const RETRY_TIMEOUT = { timeout: 20_000, interval: 100 };

describe('limite de tentativas por etapa', () => {
  it('repete a etapa até o limite e, esgotado, para a produção sem enfileirar a seguinte', async () => {
    startQueue(flakyModel(Infinity), 2);
    const id = await startWith(2);

    await expect.poll(async () => (await production(id)).state, RETRY_TIMEOUT).toBe('stopped');
    const stopped = await production(id);
    expect(stopped.stopReason).toBe('attempts_exhausted');
    expect(stopped.finishedAt).not.toBeNull();

    // A etapa em que parou é a aberta, com as duas tentativas contadas.
    expect((await steps(id)).map((step) => [step.step, step.attempts, step.finishedAt])).toEqual([
      ['brief', 1, expect.any(Date)],
      ['published', 1, expect.any(Date)],
      ['intro', 2, null],
    ]);
    // Cada tentativa paga tem a sua execução, fechada como falha com o motivo.
    const paid = await db.select().from(executions).orderBy(asc(executions.id));
    expect(paid).toHaveLength(2);
    for (const execution of paid) {
      expect(execution).toMatchObject({
        stepId: (await steps(id))[2]?.id,
        outcome: 'failed',
        failureReason: 'provider_error',
      });
      expect(execution.finishedAt).not.toBeNull();
    }
    // Nada da etapa seguinte na fila: só o job da intro, que falhou de vez.
    expect((await jobs()).map((job) => job.key)).toEqual([`production:${String(id)}:intro`]);
    // Um aviso só, da falha definitiva: a primeira tentativa, que ainda seria repetida, não avisa.
    await expect
      .poll(() => notices)
      .toEqual([
        { productionId: id, siteId: 'jardim', reason: 'attempts_exhausted', stage: 'intro' },
      ]);
  });

  it('a etapa que falha e depois passa segue para a seguinte e a produção conclui', async () => {
    startQueue(flakyModel(1), 3);
    const id = await startWith(3);

    await expect.poll(async () => (await production(id)).state, RETRY_TIMEOUT).toBe('completed');
    expect((await production(id)).stopReason).toBeNull();
    expect(notices).toEqual([]);
    expect((await steps(id)).map((step) => [step.step, step.attempts])).toEqual([
      ['brief', 1],
      ['published', 1],
      ['intro', 2],
      ['assemble', 1],
      ['deliver', 1],
    ]);
    const paid = await db.select().from(executions).orderBy(asc(executions.id));
    expect(paid.map((execution) => [execution.outcome, execution.failureReason])).toEqual([
      ['failed', 'provider_error'],
      ['succeeded', null],
    ]);
  });

  describe('parada pelo job:failed', () => {
    let events: WorkerEvents;
    beforeEach(() => {
      events = new EventEmitter() as WorkerEvents;
      stopProductionsOnExhaustion(events, {
        db,
        logger,
        admit: { maxAttempts: MAX_ATTEMPTS, maxRunning: 2 },
        notifyStop,
      });
    });

    const failed = (id: number, job: Partial<Job> = {}) => {
      events.emit('job:failed', {
        job: {
          task_identifier: RUN_STAGE_TASK,
          payload: { productionId: id, stage: 'brief' },
          attempts: 3,
          max_attempts: 3,
          ...job,
        } as Job,
        error: new Error('falhou'),
      } as never);
    };

    it('para a produção em curso com o motivo', async () => {
      const id = await start();
      failed(id);
      await expect.poll(async () => (await production(id)).stopReason).toBe('attempts_exhausted');
      expect((await production(id)).state).toBe('stopped');
      await expect
        .poll(() => notices)
        .toEqual([
          { productionId: id, siteId: 'jardim', reason: 'attempts_exhausted', stage: 'brief' },
        ]);
    });

    it('o evento repetido da mesma parada não avisa de novo', async () => {
      const id = await start();
      failed(id);
      await expect.poll(() => notices).toHaveLength(1);
      failed(id);
      // Uma parada real depois, para saber que o evento repetido já foi tratado.
      const other = await start();
      failed(other);
      await expect.poll(() => notices.map((notice) => notice.productionId)).toEqual([id, other]);
    });

    it('a vaga liberada pela parada admite a produção em espera', async () => {
      const first = await start();
      await start();
      const waiting = await start();
      expect((await production(waiting)).state).toBe('queued');
      failed(first);
      await expect.poll(async () => (await production(waiting)).state).toBe('running');
      expect((await production(first)).state).toBe('stopped');
    });

    it('ignora outra task e a falha que ainda será repetida', async () => {
      const id = await start();
      failed(id, { task_identifier: 'probe' });
      failed(id, { attempts: 2 });
      failed(id, { payload: { fora: 'do formato' } });
      // Uma parada real depois, para saber que os eventos anteriores já foram tratados.
      const other = await start();
      failed(other);
      await expect.poll(async () => (await production(other)).state).toBe('stopped');
      expect(await production(id)).toMatchObject({ state: 'running', stopReason: null });
      await expect.poll(() => notices.map((notice) => notice.productionId)).toEqual([other]);
    });

    it('não sobrescreve a produção já concluída', async () => {
      const id = await start();
      for (const stage of ['brief', 'published', 'intro', 'assemble', 'deliver']) {
        await runStage(deps(), { productionId: id, stage });
      }
      failed(id);
      const other = await start();
      failed(other);
      await expect.poll(async () => (await production(other)).state).toBe('stopped');
      expect(await production(id)).toMatchObject({ state: 'completed', stopReason: null });
      await expect.poll(() => notices.map((notice) => notice.productionId)).toEqual([other]);
    });
  });
});

/** Grava uma execução já encerrada, com o custo dado, ligada à linha da etapa. */
async function paid(stepId: number, costUsd: number | null, outcome: 'succeeded' | 'failed') {
  const at = new Date();
  await db.insert(executions).values({
    siteId: 'jardim',
    recipeId: EXAMPLE_RECIPE_ID,
    recipeVersion: 1,
    inputs: {},
    model: 'anthropic:claude-haiku-5-5',
    costUsd,
    durationMs: 10,
    outcome,
    failureReason: outcome === 'failed' ? 'timeout' : null,
    startedAt: at,
    finishedAt: at,
    stepId,
  });
}

async function stepId(id: number, stage: string): Promise<number> {
  const step = (await steps(id)).find((row) => row.step === stage);
  if (step === undefined) throw new Error(`etapa ${stage} ausente`);
  return step.id;
}

describe('teto de custo por artigo', () => {
  it('acima do teto, para antes da etapa seguinte, sem chamada paga nem job novo', async () => {
    const id = await start();
    await runStage(deps(), { productionId: id, stage: 'brief' });
    await paid(await stepId(id, 'brief'), 1.5, 'succeeded');
    const pending = await jobs();
    const before = await db.select().from(executions);

    expect(await runStage(deps(), { productionId: id, stage: 'intro' })).toBe(
      'stopped_cost_ceiling',
    );

    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await db.select().from(executions)).toEqual(before);
    expect(await jobs()).toEqual(pending);
    const stopped = await production(id);
    expect(stopped).toMatchObject({ state: 'stopped', stopReason: 'cost_ceiling' });
    expect(stopped.finishedAt).not.toBeNull();
    // A etapa em que parou: aberta, sem fim e sem tentativa contada.
    expect((await steps(id)).map((step) => [step.step, step.attempts, step.finishedAt])).toEqual([
      ['brief', 1, expect.any(Date)],
      ['intro', 0, null],
    ]);

    // O job repetido da produção parada não roda nada.
    expect(await runStage(deps(), { productionId: id, stage: 'intro' })).toBe(
      'skipped_inactive_production',
    );
    // Um aviso só, com o site, a etapa e o motivo.
    expect(notices).toEqual([
      { productionId: id, siteId: 'jardim', reason: 'cost_ceiling', stage: 'intro' },
    ]);
  });

  it('com o Slack fora do ar, a parada fica gravada e o job termina sem erro', async () => {
    const id = await start();
    await runStage(deps(), { productionId: id, stage: 'brief' });
    await paid(await stepId(id, 'brief'), 1.5, 'succeeded');
    const slack = slackWebhook({
      webhookUrl: 'https://hooks.slack.com/services/T0/B0/segredo',
      fetch: () => Promise.reject(new Error('rede fora do ar')),
    });

    expect(
      await runStage(deps({ notifyStop: createStopNotifier(slack, logger) }), {
        productionId: id,
        stage: 'intro',
      }),
    ).toBe('stopped_cost_ceiling');
    expect(await production(id)).toMatchObject({ state: 'stopped', stopReason: 'cost_ceiling' });
  });

  it('a soma inclui as tentativas que falharam na própria etapa', async () => {
    const id = await start();
    await runStage(deps(), { productionId: id, stage: 'brief' });
    // Duas tentativas da intro que falharam depois de pagar, como as deixa o job que o Graphile
    // repete: a linha da etapa aberta, com as execuções ligadas a ela.
    await db.insert(productionSteps).values({ productionId: id, step: 'intro', attempts: 2 });
    const intro = await stepId(id, 'intro');
    await paid(intro, 0.6, 'failed');
    await paid(intro, 0.6, 'failed');

    expect(await runStage(deps(), { productionId: id, stage: 'intro' })).toBe(
      'stopped_cost_ceiling',
    );
    expect(await production(id)).toMatchObject({ state: 'stopped', stopReason: 'cost_ceiling' });
    expect((await steps(id))[1]).toMatchObject({ step: 'intro', attempts: 2, finishedAt: null });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('custo igual ao teto, somado exato no banco, e custo desconhecido não param', async () => {
    const id = await start();
    await runStage(deps(), { productionId: id, stage: 'brief' });
    const brief = await stepId(id, 'brief');
    // Em JS, 0.1 + 0.2 + 0.7 passa de 1; em numeric, é exatamente 1.
    for (const cost of [0.1, 0.2, 0.7]) await paid(brief, cost, 'succeeded');
    await paid(brief, null, 'succeeded');

    expect(await runStage(deps(), { productionId: id, stage: 'intro' })).toBe('completed_stage');
    expect(await runStage(deps(), { productionId: id, stage: 'assemble' })).toBe('completed_stage');
    expect(await runStage(deps(), { productionId: id, stage: 'deliver' })).toBe(
      'completed_production',
    );
    expect(await production(id)).toMatchObject({ state: 'completed', stopReason: null });
  });

  it('a parada pelo teto libera a vaga para a mais antiga em espera', async () => {
    const first = await start();
    await runStage(deps(), { productionId: first, stage: 'brief' });
    await paid(await stepId(first, 'brief'), 1.5, 'succeeded');
    const started = await startProduction(db, request, {
      maxRunning: 1,
      maxAttempts: MAX_ATTEMPTS,
    });
    if (!started.ok) throw new Error('produção não iniciada');
    const waiting = Number(started.productionId);
    expect((await production(waiting)).state).toBe('queued');

    expect(await runStage(deps({ maxRunning: 1 }), { productionId: first, stage: 'intro' })).toBe(
      'stopped_cost_ceiling',
    );

    expect((await production(waiting)).state).toBe('running');
    expect((await jobs()).map((job) => job.key)).toContain(`production:${String(waiting)}:brief`);
  });

  it('com teto menor, o mesmo gasto para a produção', async () => {
    const id = await start();
    await runStage(deps(), { productionId: id, stage: 'brief' });
    await paid(await stepId(id, 'brief'), 0.3, 'succeeded');

    expect(
      await runStage(deps({ costCeilingUsd: 0.25 }), { productionId: id, stage: 'intro' }),
    ).toBe('stopped_cost_ceiling');
  });
});
