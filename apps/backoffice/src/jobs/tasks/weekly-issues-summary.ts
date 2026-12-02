import type { Task } from 'graphile-worker';

import { slackEscape } from '@orakel/monitoring/slack';

import type { OpenSentryIssue, SentryApi } from '../../lib/sentry-api.ts';
import type { SentryAlerts } from './notify-new-issues.ts';

export const WEEKLY_ISSUES_SUMMARY_TASK = 'weekly-issues-summary';

/** Teto de linhas do resumo: o texto de uma mensagem do Slack tem limite de tamanho. */
export const SUMMARY_MAX_ISSUES = 50;

/** Título cortado: uma mensagem do Sentry longa não estoura o limite da mensagem. */
const MAX_TITLE = 150;

export type WeeklyIssuesSummaryTaskDeps = {
  /** Clientes do Sentry e do Slack; ausentes quando falta variável (resumo desligado). */
  alerts?: SentryAlerts;
  now?: () => Date;
};

export type SummaryIssue = { issue: OpenSentryIssue; part: string | undefined };

const day = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'short',
});

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function shortTitle(title: string): string {
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
}

/** Lista dos abertos no Sentry, a partir do link de um problema (`…/issues/<id>/`). */
export function unresolvedListUrl(permalink: string): string {
  const url = new URL('../', permalink);
  url.search = 'query=is%3Aunresolved';
  return url.href;
}

/**
 * Texto do resumo: cabeçalho com a data e o total e uma linha por problema (parte, link com
 * `shortId: título` e ocorrências), até o teto; o resto vira "e mais N" com o link da lista.
 */
export function summaryText(items: SummaryIssue[], at: Date): string {
  const head = `:clipboard: *Resumo semanal dos problemas abertos* · ${day.format(at)}`;
  const first = items[0];
  if (first === undefined) return `${head}\nNenhum problema aberto no Sentry.`;
  const lines = [`${head} · ${plural(items.length, 'problema aberto', 'problemas abertos')}`];
  for (const { issue, part } of items.slice(0, SUMMARY_MAX_ISSUES)) {
    const link = `<${issue.permalink}|${slackEscape(`${issue.shortId}: ${shortTitle(issue.title)}`)}>`;
    const times = plural(issue.count, 'ocorrência', 'ocorrências');
    lines.push(`• ${slackEscape(part ?? 'parte desconhecida')} · ${link} · ${times}`);
  }
  const rest = items.length - SUMMARY_MAX_ISSUES;
  if (rest > 0) {
    const more = plural(rest, 'problema', 'problemas');
    lines.push(`… e mais ${more}: <${unresolvedListUrl(first.issue.permalink)}|lista no Sentry>`);
  }
  return lines.join('\n');
}

/**
 * Resumo semanal no Slack dos problemas abertos no Sentry (platform#994), pelo cron de segunda
 * às 9h de São Paulo, juntando os projetos da lista numa mensagem só (platform#1089). Sem
 * estado: lista os abertos, busca a parte de cada um e publica uma mensagem. Falha do Sentry ou
 * do Slack lança, para o Graphile repetir: sem efeito parcial, repetir não duplica, e a falha
 * definitiva chega ao Sentry pelo `reportJobFailures`.
 */
export function createWeeklyIssuesSummaryTask(deps: WeeklyIssuesSummaryTaskDeps): Task {
  const now = deps.now ?? (() => new Date());
  return async (_payload, helpers) => {
    const log = helpers.logger;
    const { alerts } = deps;
    if (alerts === undefined) {
      log.debug('resumo semanal de erros no Slack desligado: falta variável');
      return;
    }
    const listed: { issue: OpenSentryIssue; sentry: SentryApi }[] = [];
    for (const { slug, sentry } of alerts.projects) {
      const issues = await sentry.unresolvedIssues();
      if (issues.kind === 'falha') {
        throw new Error(`resumo semanal de erros (${slug}): ${issues.message}`);
      }
      for (const issue of issues.value) listed.push({ issue, sentry });
    }

    // Mais frequentes primeiro pela contagem total: a ordem `freq` do Sentry conta só um período.
    const open = listed.toSorted((a, b) => b.issue.count - a.issue.count);
    const items: SummaryIssue[] = [];
    for (const [index, { issue, sentry }] of open.entries()) {
      // A parte só aparece nas linhas listadas; as do "e mais N" não precisam dela.
      if (index >= SUMMARY_MAX_ISSUES) {
        items.push({ issue, part: undefined });
        continue;
      }
      const part = await sentry.part(issue.id);
      if (part.kind === 'falha') throw new Error(`resumo semanal de erros: ${part.message}`);
      items.push({ issue, part: part.value });
    }

    const sent = await alerts.slack.post(summaryText(items, now()));
    if (sent.kind === 'falha') throw new Error(`resumo semanal de erros: ${sent.message}`);
    log.info(`resumo semanal de erros enviado ao Slack (${listed.length} abertos)`);
  };
}
