import {
  RunIdSchema,
  RunSourceSchema,
  type ArticleCost,
  type ArticleProductionCost,
  type ContentRuns,
  type ProductionStatus,
  type Run,
  type SiteCost,
  type SiteGeneration,
  type SiteGenerations,
} from '@orakel/generator-contract';
import { z } from 'zod';

import {
  getArticleCost,
  getContentRuns,
  getRun,
  getSiteCost,
  getSiteGenerations,
  type GeneratorFailure,
  type GeneratorResult,
} from '../domain/generator/client.ts';
import { getEnv, type Env } from '../env.ts';
import { runProcess } from './run-process.ts';

export type GeneratorRunsEnv = Pick<Env, 'GENERATOR_SERVICE_URL' | 'GENERATOR_SERVICE_TOKEN'>;

/** As consultas, injetáveis para o teste; o padrão é o cliente do motor. */
export type GeneratorQueries = {
  getRun: typeof getRun;
  getContentRuns: typeof getContentRuns;
  getSiteCost: typeof getSiteCost;
  getArticleCost: typeof getArticleCost;
  getSiteGenerations: typeof getSiteGenerations;
};

const defaultQueries: GeneratorQueries = {
  getRun,
  getContentRuns,
  getSiteCost,
  getArticleCost,
  getSiteGenerations,
};

export const USAGE = [
  'uso: node src/bin/generator-runs.ts <consulta>',
  '  run <id>                          uma execução',
  '  content <siteId> <contentId>      as execuções de um conteúdo',
  '  cost <siteId> <AAAA-MM-DD> <AAAA-MM-DD>   o total de um site no período (datas inclusivas, UTC)',
  '  article-cost <siteId> <contentId> o custo de um artigo por produção e por etapa',
  '  generations <siteId> <AAAA-MM-DD> <AAAA-MM-DD>   as gerações de um site no período, com os totais',
].join('\n');

export type Query =
  | { kind: 'run'; runId: string }
  | { kind: 'content'; siteId: string; contentId: number }
  | { kind: 'cost'; siteId: string; from: string; to: string }
  | { kind: 'article-cost'; siteId: string; contentId: number }
  | { kind: 'generations'; siteId: string; from: string; to: string };

const SiteIdSchema = RunSourceSchema.shape.siteId;
const ContentIdSchema = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .transform(Number)
  .pipe(z.number().int().positive().max(2_147_483_647));
const DateSchema = z.iso.date();

/** Lê a consulta dos argumentos; `null` quando eles não formam uma consulta válida. */
export function parseQuery(args: readonly string[]): Query | null {
  const [kind, ...rest] = args;
  if (kind === 'run' && rest.length === 1) {
    const runId = RunIdSchema.safeParse(rest[0]);
    return runId.success ? { kind, runId: runId.data } : null;
  }
  if ((kind === 'content' || kind === 'article-cost') && rest.length === 2) {
    const siteId = SiteIdSchema.safeParse(rest[0]);
    const contentId = ContentIdSchema.safeParse(rest[1]);
    if (!siteId.success || !contentId.success) return null;
    return { kind, siteId: siteId.data, contentId: contentId.data };
  }
  if ((kind === 'cost' || kind === 'generations') && rest.length === 3) {
    const siteId = SiteIdSchema.safeParse(rest[0]);
    const from = DateSchema.safeParse(rest[1]);
    const to = DateSchema.safeParse(rest[2]);
    if (!siteId.success || !from.success || !to.success || from.data > to.data) return null;
    return { kind, siteId: siteId.data, from: from.data, to: to.data };
  }
  return null;
}

/** Custo em dólares como veio do motor, sem arredondar; `null` é desconhecido, nunca zero. */
export function formatCost(costUsd: number | null): string {
  return costUsd === null ? 'desconhecido' : `US$ ${String(costUsd)}`;
}

function formatInputs(inputs: Run['inputs']): string {
  const sections = Object.keys(inputs.profile);
  const parts = [
    `modo ${inputs.mode}`,
    `perfil: ${sections.length === 0 ? 'nenhuma seção' : sections.join(', ')}`,
    `instruções extras: ${inputs.extraInstructions === undefined ? 'não' : `${String(inputs.extraInstructions.length)} caracteres`}`,
  ];
  if (inputs.mode === 'adjust') parts.push(`comentário: ${inputs.comment}`);
  return parts.join('; ');
}

function formatSource(source: Run['source']): string {
  if (source === null) return 'sem origem';
  return source.contentId === undefined
    ? `site ${source.siteId}`
    : `site ${source.siteId}, conteúdo ${String(source.contentId)}`;
}

export function formatRun(run: Run): string[] {
  return [
    `execução ${run.id}`,
    `  receita: ${run.recipe.id} v${String(run.recipe.version)}`,
    `  modelo: ${run.model}`,
    `  entradas: ${formatInputs(run.inputs)}`,
    `  tokens: ${String(run.usage.inputTokens)} de entrada, ${String(run.usage.outputTokens)} de saída`,
    `  custo: ${formatCost(run.costUsd)}`,
    `  duração: ${String(run.durationMs)} ms`,
    `  início: ${run.startedAt}`,
    `  origem: ${formatSource(run.source)}`,
    `  desfecho: ${run.outcome.status === 'succeeded' ? 'sucesso' : `falha: ${run.outcome.reason}`}`,
  ];
}

function formatTotals(totals: {
  knownCostUsd: number;
  runCount: number;
  unknownCostRunCount: number;
}): string[] {
  return [
    `  total conhecido: ${formatCost(totals.knownCostUsd)}`,
    `  execuções: ${String(totals.runCount)}`,
    `  com custo desconhecido (fora do total): ${String(totals.unknownCostRunCount)}`,
  ];
}

export function formatContentRuns(value: ContentRuns): string[] {
  return [
    `conteúdo ${String(value.contentId)} do site ${value.siteId}`,
    ...formatTotals(value),
    ...value.runs.flatMap(formatRun),
  ];
}

export function formatSiteCost(value: SiteCost): string[] {
  return [`site ${value.siteId}, de ${value.from} a ${value.to}`, ...formatTotals(value)];
}

const PRODUCTION_STATUS_LABELS: Record<ProductionStatus, string> = {
  queued: 'na fila',
  running: 'em andamento',
  completed: 'concluída',
  stopped: 'interrompida',
};

/** Totais numa linha só, para etapa, grupo e linha da lista. */
function formatTotalsInline(totals: {
  knownCostUsd: number;
  runCount: number;
  unknownCostRunCount: number;
}): string {
  return `total conhecido ${formatCost(totals.knownCostUsd)}, ${String(totals.runCount)} execuções, ${String(totals.unknownCostRunCount)} com custo desconhecido`;
}

function formatProduction(production: ArticleProductionCost): string[] {
  const extra = production.extraInstructions;
  return [
    `produção ${production.productionId} (${PRODUCTION_STATUS_LABELS[production.status]}), pedida em ${production.requestedAt}`,
    `  instruções extras: ${extra === undefined ? 'não' : `${String(extra.length)} caracteres`}`,
    ...formatTotals(production),
    ...production.stages.map(
      (stage) =>
        `  etapa ${stage.stageId}: ${String(stage.attempts)} tentativas; ${formatTotalsInline(stage)}`,
    ),
  ];
}

export function formatArticleCost(value: ArticleCost): string[] {
  return [
    `custo do conteúdo ${String(value.contentId)} do site ${value.siteId}`,
    ...formatTotals(value),
    ...(value.productions.length === 0
      ? ['  nenhuma produção registrada no motor para este conteúdo']
      : value.productions.flatMap(formatProduction)),
  ];
}

function formatGeneration(line: SiteGeneration): string {
  if (line.kind === 'recipe_run') {
    const outcome =
      line.outcome.status === 'succeeded' ? 'sucesso' : `falha: ${line.outcome.reason}`;
    return `  geração assistida ${line.runId}, receita ${line.recipe.id} v${String(line.recipe.version)}, início ${line.startedAt}, ${outcome}; custo: ${formatCost(line.costUsd)}`;
  }
  const status =
    line.status === 'stopped'
      ? `${PRODUCTION_STATUS_LABELS.stopped}: ${line.stopReason}`
      : PRODUCTION_STATUS_LABELS[line.status];
  const content = line.contentId === null ? 'sem conteúdo' : `conteúdo ${String(line.contentId)}`;
  return `  produção ${line.productionId}, pipeline ${line.pipelineId}, início ${line.startedAt}, ${status}, ${content}; ${formatTotalsInline(line)}`;
}

export function formatSiteGenerations(value: SiteGenerations): string[] {
  return [
    `gerações do site ${value.siteId}, de ${value.from} a ${value.to}`,
    ...formatTotals(value),
    'por grupo:',
    ...value.groups.map(
      ({ group, ...totals }) =>
        `  ${group.kind === 'recipe' ? `receita ${group.recipeId}` : 'produção de artigo'}: ${formatTotalsInline(totals)}`,
    ),
    'gerações:',
    ...(value.generations.length === 0
      ? ['  nenhuma no período']
      : value.generations.map(formatGeneration)),
  ];
}

export type GeneratorRunsOutcome = { ok: true; lines: string[] } | { ok: false; message: string };

/** Motor fora do ar é aviso próprio; as outras falhas repassam a mensagem tipada do cliente. */
function failureMessage(error: GeneratorFailure): string {
  return error.kind === 'unreachable'
    ? `aviso: o motor não respondeu, nenhum valor foi consultado (${error.message})`
    : error.message;
}

/**
 * Faz a consulta pedida nos argumentos com o endereço e a credencial do ambiente e devolve as
 * linhas a imprimir. Em qualquer falha devolve só a mensagem, sem nenhum valor (nem zero).
 */
export async function runGeneratorRuns(
  args: readonly string[],
  env: GeneratorRunsEnv,
  queries: GeneratorQueries = defaultQueries,
): Promise<GeneratorRunsOutcome> {
  const query = parseQuery(args);
  if (query === null) return { ok: false, message: `consulta inválida\n${USAGE}` };

  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = env;
  if (baseUrl === undefined || token === undefined) {
    const missing = [
      baseUrl === undefined ? 'GENERATOR_SERVICE_URL' : undefined,
      token === undefined ? 'GENERATOR_SERVICE_TOKEN' : undefined,
    ].filter((name) => name !== undefined);
    return { ok: false, message: `defina ${missing.join(' e ')} para chamar o motor` };
  }

  const options = { baseUrl, token };
  switch (query.kind) {
    case 'run':
      return toOutcome(await queries.getRun(options, query.runId), formatRun);
    case 'content':
      return toOutcome(
        await queries.getContentRuns(options, query.siteId, query.contentId),
        formatContentRuns,
      );
    case 'cost': {
      const { siteId, from, to } = query;
      return toOutcome(await queries.getSiteCost(options, siteId, { from, to }), formatSiteCost);
    }
    case 'article-cost':
      return toOutcome(
        await queries.getArticleCost(options, query.siteId, query.contentId),
        formatArticleCost,
      );
    case 'generations': {
      const { siteId, from, to } = query;
      return toOutcome(
        await queries.getSiteGenerations(options, siteId, { from, to }),
        formatSiteGenerations,
      );
    }
  }
}

function toOutcome<T>(
  result: GeneratorResult<T>,
  format: (value: T) => string[],
): GeneratorRunsOutcome {
  return result.ok
    ? { ok: true, lines: format(result.value) }
    : { ok: false, message: failureMessage(result.error) };
}

// Comando de diagnóstico (workspace#185), rodado no container do Backoffice: pede ao motor uma
// execução, as execuções de um conteúdo, o total de um site num período, o custo de um artigo por
// etapa ou as gerações de um site num período, e imprime os valores.
// Sai com 1, sem imprimir valor nenhum, se a consulta é inválida, o motor não respondeu, recusou
// a credencial ou respondeu fora do contrato.
//
//   node src/bin/generator-runs.ts run 42
//   node src/bin/generator-runs.ts content <siteId> 7
//   node src/bin/generator-runs.ts cost <siteId> 2026-11-01 2026-11-30
//   node src/bin/generator-runs.ts article-cost <siteId> 7
//   node src/bin/generator-runs.ts generations <siteId> 2026-11-01 2026-11-30
if (import.meta.main) {
  await runProcess('backoffice-generator-runs', async () => {
    const outcome = await runGeneratorRuns(process.argv.slice(2), getEnv());
    if (!outcome.ok) throw new Error(`consulta ao motor falhou: ${outcome.message}`);
    console.log(outcome.lines.join('\n'));
  });
  // Mesmo motivo do generator-test.ts: o socket que ainda conectava seguraria o processo.
  process.exit();
}
