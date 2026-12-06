// Consultas de execuções e de custo (workspace#185, R3; workspace#167) e das fontes de um
// conteúdo (workspace#171): o Backoffice nunca lê as tabelas do motor, pede a ele. Seis rotas GET, atrás do Bearer como as demais:
//
//   GET /v1/runs/:id                                 RunSchema; id desconhecido: not_found
//   GET /v1/sites/:siteId/contents/:contentId/runs   ContentRunsSchema, por ordem de início
//   GET /v1/sites/:siteId/contents/:contentId/cost   ArticleCostSchema, por produção e etapa
//   GET /v1/sites/:siteId/contents/:contentId/research
//                                                    ContentResearchSchema, da produção `article`
//                                                    concluída mais recente do conteúdo
//   GET /v1/sites/:siteId/cost?from=&to=             SiteCostSchema; datas inclusivas, em UTC
//   GET /v1/sites/:siteId/generations?from=&to=      SiteGenerationsSchema; mesmo período
//
// Caminho e período são validados antes de qualquer consulta. Os totais saem do SQL (o
// `numeric` soma exato), nunca de uma soma em JS: custo nulo é desconhecido, fica fora da soma
// e é contado à parte. O prompt gravado não sai em nenhuma rota (o contrato não o tem).
// Execução ainda aberta (`running`, platform#1035) não aparece nem soma: o contrato só conhece
// desfechos, e ela entra quando a rota de executar receita a fecha.
import {
  ArticleCostSchema,
  ContentResearchSchema,
  ContentRunsSchema,
  ProduceArticleRequestSchema,
  RunInputsSchema,
  RunSchema,
  RunSourceSchema,
  SiteCostSchema,
  SiteGenerationsSchema,
  type ArticleCost,
  type ContentResearch,
  type ContentRuns,
  type ErrorCode,
  type Run,
  type SiteCost,
  type SiteGenerations,
} from '@orakel/generator-contract';
import { and, asc, desc, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import { executions, productions, productionSteps } from '../db/schema.ts';
import {
  ARTICLE_PIPELINE_ID,
  RESEARCH_STAGE_ID,
  ResearchResultSchema,
  SEO_STAGE_ID,
  SeoResultSchema,
} from '../pipelines/article.ts';

/** Prefixos dos caminhos; o cliente do Backoffice monta os mesmos. */
export const RUNS_PATH = '/v1/runs';
export const SITES_PATH = '/v1/sites';

export type QueryResult<T> =
  { ok: true; value: T } | { ok: false; code: ErrorCode; message: string };

export type QueryRoute =
  | { kind: 'run'; id: string }
  | { kind: 'content-runs'; siteId: string; contentId: string }
  | { kind: 'article-cost'; siteId: string; contentId: string }
  | { kind: 'content-research'; siteId: string; contentId: string }
  | { kind: 'site-cost'; siteId: string }
  | { kind: 'site-generations'; siteId: string };

/**
 * Reconhece o caminho de uma consulta, com os segmentos já decodificados; `null` quando não é
 * uma delas (o servidor responde not_found) e `bad_request` quando a codificação é inválida.
 */
export function matchQueryRoute(pathname: string): QueryRoute | null | 'bad_request' {
  const parts = pathname.split('/');
  let decoded: string[];
  try {
    decoded = parts.map((part) => decodeURIComponent(part));
  } catch {
    return 'bad_request';
  }
  // ['', 'v1', 'runs', id] e ['', 'v1', 'sites', siteId, ...]
  const [empty, version, resource, first, ...rest] = decoded;
  if (empty !== '' || version !== 'v1' || first === undefined) return null;
  if (resource === 'runs' && rest.length === 0) return { kind: 'run', id: first };
  if (resource !== 'sites') return null;
  if (rest.length === 1 && rest[0] === 'cost') return { kind: 'site-cost', siteId: first };
  if (rest.length === 1 && rest[0] === 'generations') {
    return { kind: 'site-generations', siteId: first };
  }
  if (rest.length === 3 && rest[0] === 'contents' && rest[2] === 'runs') {
    return { kind: 'content-runs', siteId: first, contentId: rest[1] ?? '' };
  }
  if (rest.length === 3 && rest[0] === 'contents' && rest[2] === 'cost') {
    return { kind: 'article-cost', siteId: first, contentId: rest[1] ?? '' };
  }
  if (rest.length === 3 && rest[0] === 'contents' && rest[2] === 'research') {
    return { kind: 'content-research', siteId: first, contentId: rest[1] ?? '' };
  }
  return null;
}

/** Id interno (identity bigint) a partir do id opaco; fora do formato não existe. */
const RUN_ID_PATTERN = /^[1-9]\d{0,14}$/;

/** Teto da coluna `integer` do `content_id`. */
const MAX_CONTENT_ID = 2_147_483_647;
const ContentIdSchema = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .transform(Number)
  .pipe(z.number().int().positive().max(MAX_CONTENT_ID));

const SiteIdSchema = RunSourceSchema.shape.siteId;

const PeriodSchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .refine((period) => period.from <= period.to);

export type Period = { from: string; to: string };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Período `from`..`to` da query string; datas inclusivas, então o fim é o dia seguinte a `to`. */
export function parsePeriod(params: URLSearchParams): Period | null {
  const parsed = PeriodSchema.safeParse({
    from: params.get('from') ?? undefined,
    to: params.get('to') ?? undefined,
  });
  return parsed.success ? parsed.data : null;
}

export function periodBounds({ from, to }: Period): { start: Date; end: Date } {
  return {
    start: new Date(`${from}T00:00:00.000Z`),
    end: new Date(new Date(`${to}T00:00:00.000Z`).getTime() + DAY_MS),
  };
}

type ExecutionRow = typeof executions.$inferSelect;

/** Só execuções com desfecho; a aberta não existe para as consultas. */
const finished = ne(executions.outcome, 'running');

/**
 * A linha no formato do contrato. Tokens nulos (falha antes da chamada ao modelo) viram 0: na
 * falha, o contrato conta o que foi gasto até ela. As entradas passam pelo RunInputsSchema, que
 * descarta o que o pedido gravado tem a mais (receita e origem têm campo próprio).
 */
export function toRun(row: ExecutionRow): Run {
  return RunSchema.parse({
    id: String(row.id),
    source:
      row.siteId === null
        ? null
        : { siteId: row.siteId, ...(row.contentId === null ? {} : { contentId: row.contentId }) },
    recipe: { id: row.recipeId, version: row.recipeVersion },
    inputs: RunInputsSchema.parse(row.inputs),
    model: row.model,
    usage: { inputTokens: row.inputTokens ?? 0, outputTokens: row.outputTokens ?? 0 },
    costUsd: row.costUsd,
    durationMs: row.durationMs,
    startedAt: row.startedAt.toISOString(),
    outcome:
      row.outcome === 'failed'
        ? { status: 'failed', reason: row.failureReason }
        : { status: 'succeeded' },
  });
}

// Agregados em SQL. `sum` de numeric volta como texto (exato) e vira número só no fim.
const knownCost = sql<string>`coalesce(sum(${executions.costUsd}), 0)`;
const runCount = sql<number>`count(*)::int`;
const unknownCount = sql<number>`(count(*) filter (where ${executions.costUsd} is null))::int`;

export async function getRun(db: Db, rawId: string): Promise<QueryResult<Run>> {
  const notFound = { ok: false, code: 'not_found', message: 'Execução inexistente' } as const;
  if (!RUN_ID_PATTERN.test(rawId)) return notFound;
  const [row] = await db
    .select()
    .from(executions)
    .where(and(eq(executions.id, Number(rawId)), finished))
    .limit(1);
  return row === undefined ? notFound : { ok: true, value: toRun(row) };
}

export async function getContentRuns(
  db: Db,
  rawSiteId: string,
  rawContentId: string,
): Promise<QueryResult<ContentRuns>> {
  const siteId = SiteIdSchema.safeParse(rawSiteId);
  const contentId = ContentIdSchema.safeParse(rawContentId);
  if (!siteId.success || !contentId.success) {
    return { ok: false, code: 'bad_request', message: 'Site ou conteúdo fora do formato' };
  }
  // Os totais vêm na mesma consulta (janela sobre o resultado), para nunca divergirem da lista
  // com uma execução gravada entre duas consultas.
  const rows = await db
    .select({
      execution: executions,
      knownCostUsd: sql<string>`coalesce(sum(${executions.costUsd}) over (), 0)`,
      runCount: sql<number>`(count(*) over ())::int`,
      unknownCostRunCount: sql<number>`(count(*) filter (where ${executions.costUsd} is null) over ())::int`,
    })
    .from(executions)
    .where(
      and(eq(executions.siteId, siteId.data), eq(executions.contentId, contentId.data), finished),
    )
    .orderBy(asc(executions.startedAt), asc(executions.id));
  const totals = rows[0];
  return {
    ok: true,
    value: ContentRunsSchema.parse({
      siteId: siteId.data,
      contentId: contentId.data,
      runs: rows.map((row) => toRun(row.execution)),
      knownCostUsd: Number(totals?.knownCostUsd ?? 0),
      runCount: totals?.runCount ?? 0,
      unknownCostRunCount: totals?.unknownCostRunCount ?? 0,
    }),
  };
}

type CostTotals = { knownCostUsd: number; runCount: number; unknownCostRunCount: number };

function addTotals(items: readonly CostTotals[]): CostTotals {
  return items.reduce<CostTotals>(
    (sum, item) => ({
      knownCostUsd: sum.knownCostUsd + item.knownCostUsd,
      runCount: sum.runCount + item.runCount,
      unknownCostRunCount: sum.unknownCostRunCount + item.unknownCostRunCount,
    }),
    { knownCostUsd: 0, runCount: 0, unknownCostRunCount: 0 },
  );
}

/** Só a instrução extra do pedido gravado; o resto do pedido não sai na consulta. */
const RequestExtraInstructionsSchema = z.object({
  extraInstructions: ProduceArticleRequestSchema.shape.extraInstructions,
});

/**
 * Custo de um conteúdo pelas produções que o entregaram (workspace#167). As execuções de etapa
 * não têm `content_id`: o vínculo vem da produção, e a execução, da etapa (`step_id`). Cada etapa
 * soma as execuções com desfecho no SQL, inclusive as tentativas que falharam; o total da produção
 * e o do conteúdo somam as etapas, e o contrato confere que batem.
 */
export async function getArticleCost(
  db: Db,
  rawSiteId: string,
  rawContentId: string,
): Promise<QueryResult<ArticleCost>> {
  const siteId = SiteIdSchema.safeParse(rawSiteId);
  const contentId = ContentIdSchema.safeParse(rawContentId);
  if (!siteId.success || !contentId.success) {
    return { ok: false, code: 'bad_request', message: 'Site ou conteúdo fora do formato' };
  }
  const delivered = await db
    .select({
      id: productions.id,
      state: productions.state,
      request: productions.request,
      createdAt: productions.createdAt,
    })
    .from(productions)
    .where(and(eq(productions.siteId, siteId.data), eq(productions.contentId, contentId.data)))
    .orderBy(asc(productions.createdAt), asc(productions.id));
  const stages =
    delivered.length === 0
      ? []
      : await db
          .select({
            productionId: productionSteps.productionId,
            stageId: productionSteps.step,
            attempts: productionSteps.attempts,
            knownCostUsd: knownCost,
            runCount: sql<number>`count(${executions.id})::int`,
            unknownCostRunCount: sql<number>`(count(${executions.id}) filter (where ${executions.costUsd} is null))::int`,
          })
          .from(productionSteps)
          .leftJoin(executions, and(eq(executions.stepId, productionSteps.id), finished))
          .where(
            inArray(
              productionSteps.productionId,
              delivered.map((production) => production.id),
            ),
          )
          .groupBy(productionSteps.id)
          .orderBy(asc(productionSteps.startedAt), asc(productionSteps.id));
  const productionCosts = delivered.map((production) => {
    const own = stages
      .filter((stage) => stage.productionId === production.id)
      .map((stage) => ({
        stageId: stage.stageId,
        attempts: stage.attempts,
        knownCostUsd: Number(stage.knownCostUsd),
        runCount: stage.runCount,
        unknownCostRunCount: stage.unknownCostRunCount,
      }));
    const { extraInstructions } = RequestExtraInstructionsSchema.parse(production.request);
    return {
      productionId: String(production.id),
      status: production.state,
      requestedAt: production.createdAt.toISOString(),
      ...(extraInstructions === undefined ? {} : { extraInstructions }),
      stages: own,
      ...addTotals(own),
    };
  });
  return {
    ok: true,
    value: ArticleCostSchema.parse({
      siteId: siteId.data,
      contentId: contentId.data,
      productions: productionCosts,
      ...addTotals(productionCosts),
    }),
  };
}

/**
 * Fontes e taxonomias sugeridas de um conteúdo (workspace#171), lidas dos resultados gravados das
 * etapas `research` e `seo` da produção `article` concluída mais recente que o entregou. Produção
 * de outro pipeline (a de correção também tem `content_id`) ou ainda não concluída fica de fora;
 * sem nenhuma, as listas vêm vazias. Resultado gravado fora do schema lança: é falha do motor, e
 * listas vazias esconderiam o dado corrompido como "sem fontes".
 */
export async function getContentResearch(
  db: Db,
  rawSiteId: string,
  rawContentId: string,
): Promise<QueryResult<ContentResearch>> {
  const siteId = SiteIdSchema.safeParse(rawSiteId);
  const contentId = ContentIdSchema.safeParse(rawContentId);
  if (!siteId.success || !contentId.success) {
    return { ok: false, code: 'bad_request', message: 'Site ou conteúdo fora do formato' };
  }
  const empty = { siteId: siteId.data, contentId: contentId.data, sources: [], suggestions: [] };
  const [delivered] = await db
    .select({ id: productions.id })
    .from(productions)
    .where(
      and(
        eq(productions.siteId, siteId.data),
        eq(productions.contentId, contentId.data),
        eq(productions.pipeline, ARTICLE_PIPELINE_ID),
        eq(productions.state, 'completed'),
      ),
    )
    .orderBy(desc(productions.finishedAt), desc(productions.id))
    .limit(1);
  if (delivered === undefined) {
    return { ok: true, value: ContentResearchSchema.parse(empty) };
  }
  const steps = await db
    .select({ step: productionSteps.step, result: productionSteps.result })
    .from(productionSteps)
    .where(
      and(
        eq(productionSteps.productionId, delivered.id),
        inArray(productionSteps.step, [RESEARCH_STAGE_ID, SEO_STAGE_ID]),
      ),
    );
  const result = (stage: string): unknown => steps.find((step) => step.step === stage)?.result;
  const research = ResearchResultSchema.safeParse(result(RESEARCH_STAGE_ID));
  const seo = SeoResultSchema.safeParse(result(SEO_STAGE_ID));
  if (!research.success || !seo.success) {
    throw new Error(
      `Produção ${String(delivered.id)} sem resultado válido de ${RESEARCH_STAGE_ID} ou ${SEO_STAGE_ID}`,
    );
  }
  return {
    ok: true,
    value: ContentResearchSchema.parse({
      ...empty,
      sources: research.data.sources.map(({ title, url }) => ({ title, url })),
      suggestions: seo.data.suggestions,
    }),
  };
}

export async function getSiteCost(
  db: Db,
  rawSiteId: string,
  params: URLSearchParams,
): Promise<QueryResult<SiteCost>> {
  const siteId = SiteIdSchema.safeParse(rawSiteId);
  if (!siteId.success) return { ok: false, code: 'bad_request', message: 'Site fora do formato' };
  const period = parsePeriod(params);
  if (period === null) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'Período inválido: use from e to em AAAA-MM-DD, com from até to',
    };
  }
  const { start, end } = periodBounds(period);
  const [totals] = await db
    .select({ knownCostUsd: knownCost, runCount, unknownCostRunCount: unknownCount })
    .from(executions)
    .where(
      and(
        eq(executions.siteId, siteId.data),
        gte(executions.startedAt, start),
        lt(executions.startedAt, end),
        finished,
      ),
    );
  return {
    ok: true,
    value: SiteCostSchema.parse({
      siteId: siteId.data,
      ...period,
      knownCostUsd: Number(totals?.knownCostUsd ?? 0),
      runCount: totals?.runCount ?? 0,
      unknownCostRunCount: totals?.unknownCostRunCount ?? 0,
    }),
  };
}

/** Uma linha da consulta de gerações, já com os totais do período e do grupo dela. */
type GenerationRow = {
  kind: 'article_production' | 'recipe_run';
  id: string;
  started_at: Date | string;
  pipeline_id: string | null;
  content_id: number | null;
  status: string | null;
  stop_reason: string | null;
  recipe_id: string | null;
  recipe_version: number | null;
  outcome: string | null;
  failure_reason: string | null;
  cost_usd: string | null;
  known_cost_usd: string;
  run_count: number;
  unknown_cost_run_count: number;
  group_key: string;
  group_known_cost_usd: string;
  group_run_count: number;
  group_unknown_cost_run_count: number;
  total_known_cost_usd: string;
  total_run_count: number;
  total_unknown_cost_run_count: number;
};

// As linhas e os grupos saem como vêm do SQL e só o SiteGenerationsSchema os valida, como o
// toRun faz com o RunSchema: estado, motivo e desfecho fora do contrato viram erro, não cast.
function toGeneration(row: GenerationRow): unknown {
  const startedAt = new Date(row.started_at).toISOString();
  if (row.kind === 'article_production') {
    return {
      kind: row.kind,
      status: row.status,
      ...(row.status === 'stopped' ? { stopReason: row.stop_reason } : {}),
      productionId: row.id,
      pipelineId: row.pipeline_id,
      contentId: row.content_id,
      startedAt,
      knownCostUsd: Number(row.known_cost_usd),
      runCount: row.run_count,
      unknownCostRunCount: row.unknown_cost_run_count,
    };
  }
  return {
    kind: row.kind,
    runId: row.id,
    recipe: { id: row.recipe_id, version: row.recipe_version },
    outcome:
      row.outcome === 'failed'
        ? { status: 'failed', reason: row.failure_reason }
        : { status: 'succeeded' },
    costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
    startedAt,
  };
}

function toGroupTotal(row: GenerationRow): unknown {
  return {
    group:
      row.kind === 'article_production'
        ? { kind: 'article_production' }
        : { kind: 'recipe', recipeId: row.recipe_id },
    knownCostUsd: Number(row.group_known_cost_usd),
    runCount: row.group_run_count,
    unknownCostRunCount: row.group_unknown_cost_run_count,
  };
}

/**
 * Gerações de um site num período: uma linha por produção de artigo (pela data do pedido), com
 * a soma das execuções das etapas dela, e uma por execução sem etapa (geração assistida). Uma
 * consulta só: a lista, os totais por grupo e o do período saem juntos (janelas), para nunca
 * divergirem com uma execução gravada entre duas consultas. A produção conta todas as execuções
 * das etapas, mesmo as que rodaram depois do período: o custo dela é um só.
 */
export async function getSiteGenerations(
  db: Db,
  rawSiteId: string,
  params: URLSearchParams,
): Promise<QueryResult<SiteGenerations>> {
  const siteId = SiteIdSchema.safeParse(rawSiteId);
  if (!siteId.success) return { ok: false, code: 'bad_request', message: 'Site fora do formato' };
  const period = parsePeriod(params);
  if (period === null) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'Período inválido: use from e to em AAAA-MM-DD, com from até to',
    };
  }
  const { start, end } = periodBounds(period);
  const { rows } = await db.execute<GenerationRow>(sql`
    with lines as (
      select
        'article_production' as kind,
        p.id,
        p.created_at as started_at,
        p.pipeline as pipeline_id,
        p.content_id,
        p.state as status,
        p.stop_reason,
        null::text as recipe_id,
        null::integer as recipe_version,
        null::text as outcome,
        null::text as failure_reason,
        null::numeric as cost_usd,
        coalesce(sum(e.cost_usd), 0) as known_cost_usd,
        count(e.id)::integer as run_count,
        (count(e.id) filter (where e.cost_usd is null))::integer as unknown_cost_run_count,
        'article_production' as group_key
      from generator.productions p
      left join generator.production_steps s on s.production_id = p.id
      left join generator.executions e on e.step_id = s.id and e.outcome <> 'running'
      where p.site_id = ${siteId.data} and p.created_at >= ${start} and p.created_at < ${end}
      group by p.id
      union all
      select
        'recipe_run',
        e.id,
        e.started_at,
        null,
        null,
        null,
        null,
        e.recipe_id,
        e.recipe_version,
        e.outcome,
        e.failure_reason,
        e.cost_usd,
        coalesce(e.cost_usd, 0),
        1,
        (e.cost_usd is null)::integer,
        'recipe:' || e.recipe_id
      from generator.executions e
      where e.site_id = ${siteId.data} and e.step_id is null and e.outcome <> 'running'
        and e.started_at >= ${start} and e.started_at < ${end}
    )
    select
      kind, id::text as id, started_at, pipeline_id, content_id, status, stop_reason, recipe_id,
      recipe_version, outcome, failure_reason, cost_usd::text as cost_usd,
      known_cost_usd::text as known_cost_usd, run_count, unknown_cost_run_count, group_key,
      (sum(known_cost_usd) over (partition by group_key))::text as group_known_cost_usd,
      (sum(run_count) over (partition by group_key))::integer as group_run_count,
      (sum(unknown_cost_run_count) over (partition by group_key))::integer
        as group_unknown_cost_run_count,
      (sum(known_cost_usd) over ())::text as total_known_cost_usd,
      (sum(run_count) over ())::integer as total_run_count,
      (sum(unknown_cost_run_count) over ())::integer as total_unknown_cost_run_count
    from lines
    order by started_at desc, kind desc, id desc
  `);
  const groups = new Map<string, unknown>();
  for (const row of rows) {
    if (!groups.has(row.group_key)) groups.set(row.group_key, toGroupTotal(row));
  }
  const totals = rows[0];
  return {
    ok: true,
    value: SiteGenerationsSchema.parse({
      siteId: siteId.data,
      ...period,
      generations: rows.map(toGeneration),
      groups: [...groups.values()],
      knownCostUsd: Number(totals?.total_known_cost_usd ?? 0),
      runCount: totals?.total_run_count ?? 0,
      unknownCostRunCount: totals?.total_unknown_cost_run_count ?? 0,
    }),
  };
}

/** Responde a consulta já reconhecida por matchQueryRoute. */
export function runQuery(
  db: Db,
  route: QueryRoute,
  params: URLSearchParams,
): Promise<
  QueryResult<Run | ContentRuns | ArticleCost | ContentResearch | SiteCost | SiteGenerations>
> {
  switch (route.kind) {
    case 'run':
      return getRun(db, route.id);
    case 'content-runs':
      return getContentRuns(db, route.siteId, route.contentId);
    case 'article-cost':
      return getArticleCost(db, route.siteId, route.contentId);
    case 'content-research':
      return getContentResearch(db, route.siteId, route.contentId);
    case 'site-cost':
      return getSiteCost(db, route.siteId, params);
    case 'site-generations':
      return getSiteGenerations(db, route.siteId, params);
  }
}
