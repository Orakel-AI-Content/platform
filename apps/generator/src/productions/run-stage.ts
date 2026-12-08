// Executar uma etapa de produção (workspace#186, platform#1067): o que o job `run-stage` faz.
//
// 1. Produção que não está `running` (concluída ou parada) não roda mais nada. A que já passou do
//    teto de custo (platform#1071) para aqui, com a etapa aberta e sem tentativa contada.
// 2. Abre (ou reabre, contando a tentativa) a linha da etapa em generator.production_steps. Etapa
//    já concluída não reabre: o job sai sem rodar a etapa nem abrir execução paga. É a linha da
//    etapa, e não o job, que diz se ela já foi feita (e paga).
// 3. Roda a etapa com o pedido da produção e os resultados das anteriores. A chamada paga passa
//    pelo generateLogged, com a execução ligada à etapa (`executions.step_id`): sem a linha
//    aberta, não há chamada. A leitura da web leva só as ferramentas de buscar e ler da busca do
//    provedor do modelo (llm/search.ts) e devolve, com a saída, as páginas consultadas; com
//    provedor sem busca no motor, provisoriamente, vai sem ferramentas (platform#1259). A leitura
//    do publicado vai presa ao site do pedido; a chamada de imagem passa pelo generateImageLogged,
//    também ligada à etapa, com o custo por imagem no mesmo teto; a guarda da imagem como mídia,
//    ao site do pedido (platform#1199); a entrega do artigo, ao site e à chave de entrega da
//    produção (`production:<id>`, a mesma em toda tentativa), que torna a repetição da entrega
//    idempotente no Backoffice (platform#1074); a entrega da versão corrigida, ao site, ao
//    conteúdo e à versão-base do bloco `correction` do pedido (platform#1189).
// 4. Numa transação só: grava o resultado e o fim da etapa, marca o progresso da produção e
//    enfileira a etapa seguinte — ou, na última, fecha a produção como `completed`, com o
//    `contentId` que o resultado dela traz (o conteúdo entregue), e admite a mais antiga em
//    espera na vaga liberada (admission.ts, platform#1070).
// 5. A parada pelo teto é avisada no Slack depois do commit, uma vez (notify-stop.ts,
//    platform#1093).
//
// Erro da etapa (ou do banco) sobe: o job falha e o Graphile tenta de novo, até o `max_attempts`
// do job (platform#1069). Esgotadas as tentativas, quem para a produção é o handler de
// `job:failed` (src/productions/stop.ts); a recuperação depois de queda é da platform#1068.
import { ProduceArticleRequestSchema, RunInputsSchema } from '@orakel/generator-contract';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { DeliverContent } from '../backoffice/contents.ts';
import type { StoreImage } from '../backoffice/media-uploads.ts';
import type { ReadPublished } from '../backoffice/published.ts';
import type { DeliverVersion } from '../backoffice/versions.ts';
import type { Db } from '../db/client.ts';
import { executions, productionSteps, productions } from '../db/schema.ts';
import type { ExecutionLog } from '../executions.ts';
import { generateImageLogged } from '../llm/generate-image.ts';
import {
  IMAGE_MODEL_UNAVAILABLE_MESSAGE,
  imageModelOrMissingKey,
  type ImageModelSource,
  type ImageProviderKeyMissingError,
  type ResolvedImageModel,
} from '../llm/image.ts';
import {
  MODEL_UNAVAILABLE_MESSAGE,
  modelOrMissingKey,
  ProviderKeyMissingError,
  type ModelSet,
  type ResolvedModel,
} from '../llm/model.ts';
import { searchFor, type WebSearch } from '../llm/search.ts';
import type { RecipePrompt } from '../recipes/prompt.ts';
import type { Recipe } from '../recipes/recipe.ts';
import type { StageContext, StageResult, WebRead } from '../pipelines/pipeline.ts';
import { StageError } from '../pipelines/pipeline.ts';
import { getPipeline } from '../pipelines/registry.ts';
import { generateLogged } from '../recipes/generate.ts';
import { outputName } from '../recipes/recipe.ts';
import { admitQueued } from './admission.ts';
import type { NotifyStop } from './notify-stop.ts';
import { enqueueStage, type EnqueueStage, type RunStagePayload } from './queue.ts';

/** Prazo de cada chamada paga de uma etapa ao provedor. */
export const STAGE_PROVIDER_TIMEOUT_MS = 80_000;

export type RunStageDeps = {
  db: Db;
  models: ModelSet;
  /** O modelo de imagem em vigor, lido a cada imagem (llm/image.ts, `settingsImageModel`). */
  imageModels: ImageModelSource;
  log: ExecutionLog;
  logger: Logger;
  /** Tentativas da etapa seguinte, ao enfileirá-la (PRODUCTION_STAGE_MAX_ATTEMPTS). */
  maxAttempts: number;
  /** Leitura do publicado no Backoffice (src/backoffice/published.ts). */
  readPublished: ReadPublished;
  /** Entrega do artigo ao Backoffice (src/backoffice/contents.ts). */
  deliverContent: DeliverContent;
  /** Entrega da versão corrigida ao Backoffice (src/backoffice/versions.ts). */
  deliverVersion: DeliverVersion;
  /** Guarda de imagem gerada como mídia do site (src/backoffice/media-uploads.ts). */
  storeImage: StoreImage;
  /** Teto de custo por artigo, em dólares (PRODUCTION_COST_CEILING_USD). */
  costCeilingUsd: number;
  /** Máximo de imagens no corpo do artigo (ARTICLE_BODY_IMAGES_MAX), passado à etapa. */
  bodyImagesMax: number;
  timeoutMs?: number;
  now?: () => Date;
  /** Máximo de produções `running` ao mesmo tempo (GENERATOR_MAX_RUNNING_PRODUCTIONS). */
  maxRunning: number;
  /** Aviso da parada pelo teto de custo (src/productions/notify-stop.ts). */
  notifyStop: NotifyStop;
  /** Só para os testes; em produção, o add_job da fila do motor. */
  enqueue?: EnqueueStage;
};

/** Como o job terminou, para o log e os testes. */
/** Chave de entrega da produção: estável entre as tentativas, única no motor. */
export function deliveryKeyOf(productionId: number): string {
  return `production:${String(productionId)}`;
}

/** Resultado de uma etapa que entregou o artigo (ex.: `deliver` do pipeline de exemplo). */
const DeliveredSchema = z.object({ contentId: z.number().int().positive() });

export type RunStageOutcome =
  | 'completed_stage'
  | 'completed_production'
  | 'stopped_cost_ceiling'
  | 'skipped_finished_stage'
  | 'skipped_inactive_production';

/**
 * Se o custo conhecido da produção já passou do teto. Soma e comparação no SQL, sobre `numeric`
 * (como os totais de routes/runs.ts): nenhuma soma de ponto flutuante em JS. Entram todas as
 * execuções ligadas às etapas da produção, inclusive as tentativas que falharam; custo nulo
 * (preço desconhecido) fica fora da soma.
 */
export async function costCeilingExceeded(
  db: Db,
  productionId: number,
  ceilingUsd: number,
): Promise<boolean> {
  const [row] = await db
    .select({
      exceeded: sql<boolean>`coalesce(sum(${executions.costUsd}), 0) > ${String(ceilingUsd)}::numeric`,
    })
    .from(executions)
    .innerJoin(productionSteps, eq(executions.stepId, productionSteps.id))
    .where(eq(productionSteps.productionId, productionId));
  return row?.exceeded === true;
}

export async function runStage(
  deps: RunStageDeps,
  { productionId, stage: stageId }: RunStagePayload,
): Promise<RunStageOutcome> {
  const { db, logger, maxAttempts, enqueue = enqueueStage } = deps;
  const [production] = await db.select().from(productions).where(eq(productions.id, productionId));
  if (production === undefined) throw new Error(`Produção ${String(productionId)} não existe`);
  if (production.state !== 'running') {
    logger.info(
      { productionId, stage: stageId, state: production.state },
      'etapa de produção que não está em curso; nada a fazer',
    );
    return 'skipped_inactive_production';
  }

  const found = getPipeline(production.pipeline);
  if (!found.ok) throw new Error(`Pipeline desconhecido: ${found.pipelineId}`);
  const { stages } = found.pipeline;
  const index = stages.findIndex((candidate) => candidate.id === stageId);
  const stage = stages[index];
  if (stage === undefined) {
    throw new Error(`Etapa ${stageId} fora do pipeline ${found.pipeline.id}`);
  }

  // Passou do teto: para a produção e deixa a etapa aberta, sem tentativa contada, como a etapa
  // em que parou. Sem chamada paga nem etapa seguinte na fila.
  if (await costCeilingExceeded(db, productionId, deps.costCeilingUsd)) {
    const stopped = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(productions)
        .set({ state: 'stopped', stopReason: 'cost_ceiling', finishedAt: sql`now()` })
        .where(and(eq(productions.id, productionId), eq(productions.state, 'running')))
        .returning({ id: productions.id });
      if (row === undefined) return false;
      await tx
        .insert(productionSteps)
        .values({ productionId, step: stageId })
        .onConflictDoNothing({ target: [productionSteps.productionId, productionSteps.step] });
      // A parada libera a vaga: a mais antiga em espera entra na mesma transação.
      await admitQueued(tx, { maxRunning: deps.maxRunning, maxAttempts, enqueue });
      return true;
    });
    if (!stopped) return 'skipped_inactive_production';
    logger.warn(
      { productionId, stage: stageId, costCeilingUsd: deps.costCeilingUsd },
      'produção passou do teto de custo; parada antes da etapa',
    );
    await deps.notifyStop({
      productionId,
      siteId: production.siteId,
      reason: 'cost_ceiling',
      stage: stageId,
    });
    return 'stopped_cost_ceiling';
  }

  // Abre a etapa, ou conta mais uma tentativa; a concluída não volta (o WHERE do conflito).
  const [step] = await db
    .insert(productionSteps)
    .values({ productionId, step: stageId, attempts: 1 })
    .onConflictDoUpdate({
      target: [productionSteps.productionId, productionSteps.step],
      set: { attempts: sql`${productionSteps.attempts} + 1` },
      setWhere: isNull(productionSteps.finishedAt),
    })
    .returning({ id: productionSteps.id, attempts: productionSteps.attempts });
  if (step === undefined) {
    logger.info({ productionId, stage: stageId }, 'etapa já concluída; não roda de novo');
    return 'skipped_finished_stage';
  }

  const request = ProduceArticleRequestSchema.parse(production.request);
  const before = new Set(stages.slice(0, index).map((candidate) => candidate.id));
  const done = await db
    .select({ step: productionSteps.step, result: productionSteps.result })
    .from(productionSteps)
    .where(
      and(eq(productionSteps.productionId, productionId), isNotNull(productionSteps.finishedAt)),
    );
  const previous: Record<string, StageResult> = {};
  for (const row of done) {
    if (before.has(row.step)) previous[row.step] = row.result as StageResult;
  }

  const now = deps.now ?? (() => new Date());
  const timeoutMs = deps.timeoutMs ?? STAGE_PROVIDER_TIMEOUT_MS;
  // As entradas que toda execução da etapa grava, de receita ou de imagem.
  const inputs = RunInputsSchema.parse({
    mode: 'generate',
    profile: request.profile,
    extraInstructions: request.extraInstructions,
  });

  // A chamada paga da etapa; com `web`, a leitura externa, com a busca do provedor do modelo.
  const callPaid = async <Output>(
    recipe: Recipe<Output>,
    prompt: RecipePrompt,
    web: boolean,
  ): Promise<WebRead<Output>> => {
    const ref = { id: recipe.id, version: recipe.version };
    // O modelo em vigor, lido a cada chamada paga (platform#1252): a etapa que começa depois de
    // uma troca já usa o novo. Sem saber qual é, a tentativa falha antes de abrir a execução e a
    // fila a repete, lendo a configuração de novo. Com o provedor do modelo sem chave, o
    // `generateLogged` registra a execução como falha e a tentativa falha com o erro que nomeia o
    // provedor (platform#1256).
    let model: ResolvedModel | ProviderKeyMissingError;
    try {
      model = await modelOrMissingKey(deps.models, recipe.id);
    } catch (error) {
      logger.error({ err: error, recipe: recipe.id }, 'modelo em vigor indisponível');
      throw new StageError(`Receita ${recipe.id}: ${MODEL_UNAVAILABLE_MESSAGE}`);
    }
    // Sem chave não há chamada: a busca do provedor também não entra.
    let search: WebSearch | undefined;
    if (web && !(model instanceof ProviderKeyMissingError)) {
      search = searchFor(model.provider);
      // PROVISÓRIO (platform#1259; sai na workspace#202): provedor sem busca no motor. A chamada
      // segue sem ferramentas, sem cair na busca `fixture`; o log diz o motivo, sem nada do pedido.
      if (search === undefined) {
        logger.warn(
          {
            productionId,
            stage: stageId,
            recipe: recipe.id,
            provider: model.provider,
            model: model.id,
            reason: 'provider_without_search',
          },
          'leitura externa sem web: o provedor do modelo ainda não tem busca no motor',
        );
      }
    }
    const result = await generateLogged(
      { log: deps.log, now, timeoutMs, logger },
      model,
      { source: { siteId: request.siteId }, recipe: ref, inputs, stepId: step.id },
      {
        ...prompt,
        schema: recipe.outputSchema,
        name: outputName(recipe.id, 'generate'),
        ref,
        ...(search === undefined ? {} : { search }),
      },
    );
    if (!result.ok) throw new StageError(`Receita ${recipe.id}: ${result.message}`);
    return {
      output: result.generated.output,
      pages: result.generated.pages,
      searched: search !== undefined,
    };
  };

  const context: StageContext = {
    productionId,
    request,
    previous,
    bodyImagesMax: deps.bodyImagesMax,
    callRecipe: async (recipe, prompt) => (await callPaid(recipe, prompt, false)).output,
    callRecipeWithWeb: (recipe, prompt) => callPaid(recipe, prompt, true),
    generateImage: async (prompt, options) => {
      // O modelo de imagem em vigor, lido a cada imagem (platform#1275): a troca salva vale da
      // imagem seguinte. Sem saber qual é, a imagem falha antes de abrir a execução, como falha
      // anotada da etapa, que segue sem ela: repetir a etapa pagaria de novo as já geradas. Com o
      // provedor dele sem chave, o `generateImageLogged` registra a execução como falha.
      let imageModel: ResolvedImageModel | ImageProviderKeyMissingError;
      try {
        imageModel = await imageModelOrMissingKey(deps.imageModels);
      } catch (error) {
        logger.error({ err: error }, 'modelo de imagem em vigor indisponível');
        throw new StageError(`Imagem: ${IMAGE_MODEL_UNAVAILABLE_MESSAGE}`);
      }
      const generated = await generateImageLogged(
        { log: deps.log, now, timeoutMs, logger },
        imageModel,
        { source: { siteId: request.siteId }, inputs, stepId: step.id },
        prompt,
        options,
      );
      if (!generated.ok) throw new StageError(`Imagem: ${generated.message}`);
      return generated.image;
    },
    storeImage: (image) => deps.storeImage(request.siteId, image),
    readPublished: () => deps.readPublished(request.siteId),
    deliver: (content, assessment) =>
      deps.deliverContent({
        siteId: request.siteId,
        deliveryKey: deliveryKeyOf(productionId),
        content,
        ...(assessment === undefined ? {} : { assessment }),
      }),
    deliverVersion: ({ content, assessment }) => {
      const { correction } = request;
      // Só o pedido de correção diz qual conteúdo e qual versão-base: sem ele, nada é entregue.
      if (correction === undefined) {
        return Promise.reject(new StageError('Pedido sem os dados da correção'));
      }
      return deps.deliverVersion({
        siteId: request.siteId,
        contentId: correction.contentId,
        baseVersion: correction.baseVersion,
        content,
        assessment,
      });
    },
  };
  const result = await stage.run(context);

  const next = stages[index + 1];
  const finished = await db.transaction(async (tx) => {
    const [closed] = await tx
      .update(productionSteps)
      .set({ result, finishedAt: sql`now()` })
      .where(and(eq(productionSteps.id, step.id), isNull(productionSteps.finishedAt)))
      .returning({ id: productionSteps.id });
    if (closed === undefined) return false;
    if (next === undefined) {
      const delivered = DeliveredSchema.safeParse(result);
      await tx
        .update(productions)
        .set({
          state: 'completed',
          contentId: delivered.success ? delivered.data.contentId : null,
          progressedAt: sql`now()`,
          finishedAt: sql`now()`,
        })
        .where(and(eq(productions.id, productionId), eq(productions.state, 'running')));
      await admitQueued(tx, { maxRunning: deps.maxRunning, maxAttempts, enqueue });
    } else {
      await tx
        .update(productions)
        .set({ progressedAt: sql`now()` })
        .where(eq(productions.id, productionId));
      await enqueue(tx, { productionId, stage: next.id }, { maxAttempts });
    }
    return true;
  });
  if (!finished) {
    logger.warn(
      { productionId, stage: stageId },
      'etapa concluída por outro job; resultado descartado',
    );
    return 'skipped_finished_stage';
  }
  logger.info(
    { productionId, stage: stageId, attempts: step.attempts, next: next?.id ?? null },
    next === undefined ? 'produção concluída' : 'etapa concluída',
  );
  return next === undefined ? 'completed_production' : 'completed_stage';
}
