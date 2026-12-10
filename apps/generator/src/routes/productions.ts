// Produzir artigo e consultar o andamento (workspace#186, platform#1072). Duas rotas, atrás do
// Bearer como as demais:
//
//   POST /v1/productions       ProduceArticleRequestSchema → ProduceArticleResponseSchema; grava a
//                              produção e enfileira a primeira etapa na mesma transação
//                              (productions/start.ts) e responde sem esperar etapa nenhuma
//   GET /v1/productions/:id    ProductionProgressSchema; id desconhecido ou fora do formato:
//                              not_found
//
// O pedido é validado pelo contrato antes de tocar no banco; pipeline desconhecido é bad_request.
// Perfil sem as seções que o pipeline exige (platform#1305) é missing_profile_sections, com a
// lista, como em "executar receita"; nada é gravado.
// A etapa atual (e a da parada) é a primeira do pipeline que ainda não foi concluída, e não a
// linha aberta em production_steps: entre o enfileiramento e o job abrir a etapa, ela não existe.
import {
  ProduceArticleRequestSchema,
  ProduceArticleResponseSchema,
  ProductionProgressSchema,
  type ProduceArticleResponse,
  type ProductionProgress,
} from '@orakel/generator-contract';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { productionSteps, productions } from '../db/schema.ts';
import { getPipeline } from '../pipelines/registry.ts';
import type { EnqueueStage } from '../productions/queue.ts';
import { startProduction } from '../productions/start.ts';
import type { RunRecipeFailure } from './run-recipe.ts';
import type { QueryResult } from './runs.ts';

/** Caminho das produções; o cliente do Backoffice monta o mesmo. */
export const PRODUCTIONS_PATH = '/v1/productions';

/**
 * Teto do corpo do pedido: pauta de 4000 caracteres, até 10 anexos de 20 000 e o perfil cabem
 * com folga, como em executar receita.
 */
export const PRODUCE_MAX_BODY_BYTES = 512 * 1024;

export type ProductionRoute = { kind: 'produce' } | { kind: 'progress'; id: string };

/**
 * Reconhece a rota de produção pelo método e caminho, com o id já decodificado; `null` quando
 * não é uma delas e `bad_request` quando a codificação é inválida.
 */
export function matchProductionRoute(
  method: string | undefined,
  pathname: string,
): ProductionRoute | null | 'bad_request' {
  if (pathname === PRODUCTIONS_PATH) return method === 'POST' ? { kind: 'produce' } : null;
  const prefix = `${PRODUCTIONS_PATH}/`;
  if (method !== 'GET' || !pathname.startsWith(prefix)) return null;
  const raw = pathname.slice(prefix.length);
  if (raw === '' || raw.includes('/')) return null;
  try {
    return { kind: 'progress', id: decodeURIComponent(raw) };
  } catch {
    return 'bad_request';
  }
}

/** Valida o pedido pelo contrato e inicia a produção; nada toca no banco antes disso. */
export async function produceArticle(
  db: Db,
  body: unknown,
  options: { maxRunning: number; maxAttempts: number; enqueue?: EnqueueStage },
): Promise<{ ok: true; value: ProduceArticleResponse } | RunRecipeFailure> {
  const parsed = ProduceArticleRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, code: 'bad_request', message: 'Pedido fora do contrato' };
  }
  const started = await startProduction(db, parsed.data, options);
  if (!started.ok) {
    if (started.code === 'missing_profile_sections') {
      return {
        ok: false,
        code: 'missing_profile_sections',
        message: 'O perfil não tem as seções exigidas pelo pipeline',
        missingSections: started.missingSections,
      };
    }
    return {
      ok: false,
      code: 'bad_request',
      message: `Pipeline desconhecido: ${started.pipelineId}`,
    };
  }
  return {
    ok: true,
    value: ProduceArticleResponseSchema.parse({ productionId: started.productionId }),
  };
}

type ProductionRow = typeof productions.$inferSelect;
type StepRow = Pick<typeof productionSteps.$inferSelect, 'step' | 'finishedAt'>;

/**
 * O andamento no formato do contrato, a partir da produção, das etapas dela (em qualquer ordem)
 * e das etapas do pipeline, na ordem dele. Estado que o contrato não representa (em curso ou
 * parada sem etapa pendente, pipeline fora do registro) lança: é falha do motor, não do pedido.
 */
export function toProgress(
  production: ProductionRow,
  steps: readonly StepRow[],
  stages: readonly string[],
): ProductionProgress {
  const completedStages = steps
    .filter((step): step is StepRow & { finishedAt: Date } => step.finishedAt !== null)
    .toSorted((a, b) => a.finishedAt.getTime() - b.finishedAt.getTime())
    .map((step) => step.step);
  const pending = stages.find((stage) => !completedStages.includes(stage));
  const base = {
    productionId: String(production.id),
    siteId: production.siteId,
    pipelineId: production.pipeline,
    stages,
    completedStages,
    contentId: production.contentId,
  };
  const pendingStage = (): string => {
    if (pending === undefined) {
      throw new Error(
        `Produção ${String(production.id)} ${production.state} sem etapa pendente no pipeline`,
      );
    }
    return pending;
  };
  switch (production.state) {
    case 'queued':
    case 'completed':
      return ProductionProgressSchema.parse({
        status: production.state,
        ...base,
        currentStage: null,
      });
    case 'running':
      return ProductionProgressSchema.parse({
        status: 'running',
        ...base,
        currentStage: pendingStage(),
      });
    case 'stopped':
      return ProductionProgressSchema.parse({
        status: 'stopped',
        ...base,
        currentStage: null,
        stopReason: production.stopReason,
        stoppedAtStage: pendingStage(),
      });
  }
}

/** Id interno (identity bigint) a partir do id opaco; fora do formato não existe. */
const PRODUCTION_ID_PATTERN = /^[1-9]\d{0,14}$/;

export async function getProductionProgress(
  db: Db,
  rawId: string,
): Promise<QueryResult<ProductionProgress>> {
  const notFound = { ok: false, code: 'not_found', message: 'Produção inexistente' } as const;
  if (!PRODUCTION_ID_PATTERN.test(rawId)) return notFound;
  const id = Number(rawId);
  // Produção e etapas na mesma leitura consistente: uma etapa concluída entre duas consultas
  // não pode aparecer com a produção ainda no estado anterior.
  const read = await db.transaction(
    async (tx) => {
      const [production] = await tx.select().from(productions).where(eq(productions.id, id));
      if (production === undefined) return null;
      const steps = await tx
        .select({ step: productionSteps.step, finishedAt: productionSteps.finishedAt })
        .from(productionSteps)
        .where(eq(productionSteps.productionId, id))
        .orderBy(asc(productionSteps.id));
      return { production, steps };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
  if (read === null) return notFound;
  const found = getPipeline(read.production.pipeline);
  if (!found.ok) throw new Error(`Pipeline desconhecido: ${found.pipelineId}`);
  const stages = found.pipeline.stages.map((stage) => stage.id);
  return { ok: true, value: toProgress(read.production, read.steps, stages) };
}
