import {
  BRIEF_SUGGESTIONS_RECIPE_ID,
  EXAMPLE_RECIPE_ID,
  REFERENCE_TEST_RECIPE_ID,
  SITE_PROFILE_RECIPE_ID,
  type GenerationGroup,
  type GenerationGroupTotal,
  type SiteGeneration,
} from '@orakel/generator-contract';

import {
  getSiteGenerations,
  type CostPeriod,
  type GeneratorClientOptions,
} from '../generator/client.ts';

// Tipo de conteúdo das gerações do site e mês da tela "Custo da geração" (workspace#167, R3).
// O motor só conhece a receita de cada execução e se ela é produção de artigo; o tipo é do
// Backoffice, por esta tabela. Receita nova ganha uma linha aqui; sem linha, cai em "Outros".
// O mês é contado em UTC, como o motor soma (a produção entra no mês em que foi pedida).

export const ARTICLE_KIND = 'Artigo';
export const OTHER_KIND = 'Outros';

/**
 * Receita → tipo. As da tela de teste (`example`, `reference-test`) não são conteúdo do site:
 * ficam em "Outros", como qualquer receita sem linha.
 */
export const RECIPE_KINDS: Readonly<Record<string, string>> = {
  [SITE_PROFILE_RECIPE_ID]: 'Perfil do site',
  [BRIEF_SUGGESTIONS_RECIPE_ID]: 'Pautas',
  [EXAMPLE_RECIPE_ID]: OTHER_KIND,
  [REFERENCE_TEST_RECIPE_ID]: OTHER_KIND,
};

/** Ordem dos tipos nos totais: artigo, os da tabela e, por último, "Outros". */
const KIND_ORDER = [
  ARTICLE_KIND,
  ...new Set(Object.values(RECIPE_KINDS).filter((kind) => kind !== OTHER_KIND)),
  OTHER_KIND,
];

function recipeKind(recipeId: string): string {
  return Object.hasOwn(RECIPE_KINDS, recipeId) ? RECIPE_KINDS[recipeId]! : OTHER_KIND;
}

/** Tipo de um grupo dos totais do motor. */
export function groupKind(group: GenerationGroup): string {
  return group.kind === 'article_production' ? ARTICLE_KIND : recipeKind(group.recipeId);
}

/** Tipo de uma linha da lista de gerações. */
export function generationKind(line: SiteGeneration): string {
  return line.kind === 'article_production' ? ARTICLE_KIND : recipeKind(line.recipe.id);
}

export type KindTotal = {
  kind: string;
  knownCostUsd: number;
  runCount: number;
  unknownCostRunCount: number;
};

/** Totais por tipo: soma os grupos do motor de mesmo tipo, na ordem de `KIND_ORDER`. */
export function totalsByKind(groups: GenerationGroupTotal[]): KindTotal[] {
  const byKind = new Map<string, KindTotal>();
  for (const { group, knownCostUsd, runCount, unknownCostRunCount } of groups) {
    const kind = groupKind(group);
    const total = byKind.get(kind) ?? {
      kind,
      knownCostUsd: 0,
      runCount: 0,
      unknownCostRunCount: 0,
    };
    total.knownCostUsd += knownCostUsd;
    total.runCount += runCount;
    total.unknownCostRunCount += unknownCostRunCount;
    byKind.set(kind, total);
  }
  return [...byKind.values()].sort(
    (a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
  );
}

/** Mês no formato `AAAA-MM`. */
export type CostMonth = string;

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Mês corrente em UTC. */
export function currentCostMonth(now: Date): CostMonth {
  return now.toISOString().slice(0, 7);
}

/** `?mes=` da URL: `AAAA-MM` válido fica; ausente, inválido ou repetido, o mês atual em UTC. */
export function parseCostMonth(value: unknown, now: Date): CostMonth {
  return typeof value === 'string' && MONTH.test(value) ? value : currentCostMonth(now);
}

/** Período do motor para o mês: do dia 1 ao último dia, inclusivos. */
export function monthPeriod(month: CostMonth): CostPeriod {
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(lastDay).padStart(2, '0')}` };
}

/**
 * Meses do seletor: os `count` últimos até o atual, do mais recente ao mais antigo, com o
 * escolhido incluído mesmo que seja mais antigo ou futuro.
 */
export function recentCostMonths(now: Date, selected: CostMonth, count = 12): CostMonth[] {
  const months: CostMonth[] = [];
  for (let i = 0; i < count; i++) {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push(currentCostMonth(date));
  }
  if (!months.includes(selected)) months.push(selected);
  return months.sort().reverse();
}

/** O que a tela mostra do mês: total, totais por tipo e as linhas com o tipo de cada uma. */
export type GenerationCost = {
  total: { knownCostUsd: number; runCount: number; unknownCostRunCount: number };
  kinds: KindTotal[];
  rows: { generation: SiteGeneration; kind: string }[];
};

/**
 * Gerações do site no mês, lidas do motor e traduzidas em tipos. Sem motor configurado
 * (`options` nulo) ou com qualquer falha dele, `null`: a tela avisa que o custo está
 * indisponível, sem derrubar o resto. Total, totais e linhas saem da mesma resposta, que o
 * contrato já confere (o total bate com as linhas).
 */
export async function readGenerationCost(
  options: GeneratorClientOptions | null,
  siteId: string,
  month: CostMonth,
): Promise<GenerationCost | null> {
  if (options === null) return null;
  const result = await getSiteGenerations(options, siteId, monthPeriod(month));
  if (!result.ok) return null;
  const { knownCostUsd, runCount, unknownCostRunCount, groups, generations } = result.value;
  return {
    total: { knownCostUsd, runCount, unknownCostRunCount },
    kinds: totalsByKind(groups),
    rows: generations.map((generation) => ({ generation, kind: generationKind(generation) })),
  };
}
