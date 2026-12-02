// Executar uma etapa de produção (workspace#186, platform#1067): o que o job `run-stage` faz.
//
// 1. Produção que não está `running` (concluída ou parada) não roda mais nada.
// 2. Abre (ou reabre, contando a tentativa) a linha da etapa em generator.production_steps. Etapa
//    já concluída não reabre: o job sai sem rodar a etapa nem abrir execução paga. É a linha da
//    etapa, e não o job, que diz se ela já foi feita (e paga).
// 3. Roda a etapa com o pedido da produção e os resultados das anteriores. A chamada paga passa
//    pelo generateLogged, com a execução ligada à etapa (`executions.step_id`): sem a linha
//    aberta, não há chamada. A leitura do publicado vai presa ao site do pedido.
// 4. Numa transação só: grava o resultado e o fim da etapa, marca o progresso da produção e
//    enfileira a etapa seguinte — ou, na última, fecha a produção como `completed` e admite a
//    mais antiga em espera na vaga liberada (admission.ts, platform#1070).
//
// Erro da etapa (ou do banco) sobe: o job falha e o Graphile tenta de novo. Limite de
// tentativas e motivo de parada são da platform#1069; a recuperação depois de queda, da #1068.
import { ProduceArticleRequestSchema, RunInputsSchema } from '@orakel/generator-contract';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { ReadPublished } from '../backoffice/published.ts';
import type { Db } from '../db/client.ts';
import { productionSteps, productions } from '../db/schema.ts';
import type { ExecutionLog } from '../executions.ts';
import type { ModelSet } from '../llm/model.ts';
import type { StageContext, StageResult } from '../pipelines/pipeline.ts';
import { StageError } from '../pipelines/pipeline.ts';
import { getPipeline } from '../pipelines/registry.ts';
import { generateLogged } from '../recipes/generate.ts';
import { outputName } from '../recipes/recipe.ts';
import { admitQueued } from './admission.ts';
import { enqueueStage, type EnqueueStage, type RunStagePayload } from './queue.ts';

/** Prazo de cada chamada paga de uma etapa ao provedor. */
export const STAGE_PROVIDER_TIMEOUT_MS = 80_000;

export type RunStageDeps = {
  db: Db;
  models: ModelSet;
  log: ExecutionLog;
  logger: Logger;
  /** Leitura do publicado no Backoffice (src/backoffice/published.ts). */
  readPublished: ReadPublished;
  timeoutMs?: number;
  now?: () => Date;
  /** Máximo de produções `running` ao mesmo tempo (GENERATOR_MAX_RUNNING_PRODUCTIONS). */
  maxRunning: number;
  /** Só para os testes; em produção, o add_job da fila do motor. */
  enqueue?: EnqueueStage;
};

/** Como o job terminou, para o log e os testes. */
export type RunStageOutcome =
  | 'completed_stage'
  | 'completed_production'
  | 'skipped_finished_stage'
  | 'skipped_inactive_production';

export async function runStage(
  deps: RunStageDeps,
  { productionId, stage: stageId }: RunStagePayload,
): Promise<RunStageOutcome> {
  const { db, logger, enqueue = enqueueStage } = deps;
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

  const context: StageContext = {
    request,
    previous,
    callRecipe: async (recipe, prompt) => {
      const ref = { id: recipe.id, version: recipe.version };
      const result = await generateLogged(
        {
          log: deps.log,
          now: deps.now ?? (() => new Date()),
          timeoutMs: deps.timeoutMs ?? STAGE_PROVIDER_TIMEOUT_MS,
          logger,
        },
        deps.models.forRecipe(recipe.id),
        {
          source: { siteId: request.siteId },
          recipe: ref,
          inputs: RunInputsSchema.parse({
            mode: 'generate',
            profile: request.profile,
            extraInstructions: request.extraInstructions,
          }),
          stepId: step.id,
        },
        { ...prompt, schema: recipe.outputSchema, name: outputName(recipe.id, 'generate'), ref },
      );
      if (!result.ok) throw new StageError(`Receita ${recipe.id}: ${result.message}`);
      return result.generated.output;
    },
    readPublished: () => deps.readPublished(request.siteId),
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
      await tx
        .update(productions)
        .set({ state: 'completed', progressedAt: sql`now()`, finishedAt: sql`now()` })
        .where(and(eq(productions.id, productionId), eq(productions.state, 'running')));
      await admitQueued(tx, { maxRunning: deps.maxRunning, enqueue });
    } else {
      await tx
        .update(productions)
        .set({ progressedAt: sql`now()` })
        .where(eq(productions.id, productionId));
      await enqueue(tx, { productionId, stage: next.id });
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
