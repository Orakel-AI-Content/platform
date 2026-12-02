import type { JobHelpers, Task } from 'graphile-worker';

import type { Db } from '../../db/client.ts';
import { readAlertMark, writeAlertMark } from '../../domain/alerts/mark.ts';
import type { SentryApi, SentryIssue } from '../../lib/sentry-api.ts';
import { slackEscape, type SlackWebhook } from '@orakel/monitoring/slack';

export const NOTIFY_NEW_ISSUES_TASK = 'notify-new-issues';

/** Folga para o atraso de indexação do Sentry: a janela termina um pouco antes de agora. */
export const NOTIFY_MARGIN_MS = 60_000;

/** Um projeto do Sentry lido pelos avisos: o slug (chave da marca) e o cliente dele. */
export type SentryProject = { slug: string; sentry: SentryApi };

/** Projetos do Sentry, na ordem da lista, e o webhook do canal. */
export type SentryAlerts = { projects: SentryProject[]; slack: SlackWebhook };

export type NotifyNewIssuesTaskDeps = {
  db: Db;
  /** Clientes do Sentry e do Slack; ausentes quando falta variável (aviso desligado). */
  alerts?: SentryAlerts;
  now?: () => Date;
};

export type IssueNotice = { kind: 'novo' | 'voltou'; at: Date; issue: SentryIssue };

const when = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'short',
  timeStyle: 'short',
});

/** Texto do aviso: tipo, parte de origem, quando, mensagem do erro e link para o Sentry. */
export function noticeText(notice: IssueNotice, part: string | undefined): string {
  const { issue } = notice;
  const head =
    notice.kind === 'novo' ? ':rotating_light: *Problema novo*' : ':repeat: *Problema que voltou*';
  const lines = [
    `${head} · ${slackEscape(part ?? 'parte desconhecida')} · ${when.format(notice.at)} (horário de Brasília)`,
    `<${issue.permalink}|${slackEscape(`${issue.shortId}: ${issue.title}`)}>`,
  ];
  if (issue.culprit !== '') lines.push(`_${slackEscape(issue.culprit)}_`);
  return lines.join('\n');
}

const inWindow = (at: Date, from: Date, to: Date) => at > from && at <= to;

/** Como terminou a rodada de um projeto: `slack` quando o canal falhou (para a execução). */
type ProjectOutcome = 'ok' | 'sentry' | 'slack';

type Logger = JobHelpers['logger'];

/**
 * Aviso no Slack de problema novo ou que voltou no Sentry (platform#993), pelo cron a cada 5
 * minutos, para cada projeto da lista, cada um com a sua marca (platform#1089). Janela
 * `(marca, agora − folga]`: novo é `firstSeen` na janela; voltou é a regressão mais recente
 * (atividade `set_regression`) na janela, o que não repete o aviso enquanto o problema segue
 * regredido. Os avisos saem em ordem e a marca avança a cada um enviado; falha do Sentry ou do
 * Slack fica no log, sem lançar, e a próxima execução retoma do último enviado. Falha do Sentry
 * num projeto pula só ele; falha do Slack para a execução (o canal é o mesmo). Sem marca, ela
 * nasce no fim da janela, sem avisar o passado; o primeiro projeto herda a de antes da lista.
 */
export function createNotifyNewIssuesTask(deps: NotifyNewIssuesTaskDeps): Task {
  const now = deps.now ?? (() => new Date());
  return async (_payload, helpers) => {
    const log = helpers.logger;
    const { alerts } = deps;
    if (alerts === undefined) {
      log.debug('aviso de erros no Slack desligado: falta variável');
      return;
    }
    const to = new Date(now().getTime() - NOTIFY_MARGIN_MS);
    for (const [index, project] of alerts.projects.entries()) {
      const outcome = await notifyProject(deps.db, project, alerts.slack, to, index === 0, log);
      if (outcome === 'slack') return;
    }
  };
}

async function notifyProject(
  db: Db,
  { slug, sentry }: SentryProject,
  slack: SlackWebhook,
  to: Date,
  first: boolean,
  log: Logger,
): Promise<ProjectOutcome> {
  const mark = await readAlertMark(db, slug, { adoptLegacy: first });
  if (mark === undefined) {
    await writeAlertMark(db, slug, to);
    log.info(`aviso de erros no Slack de ${slug} começa em ${to.toISOString()}`);
    return 'ok';
  }
  if (to <= mark) return 'ok';

  const listed = await sentry.issuesSeenSince(mark);
  if (listed.kind === 'falha') {
    log.warn(`aviso de erros no Slack (${slug}): ${listed.message}`);
    return 'sentry';
  }

  const notices: IssueNotice[] = [];
  for (const issue of listed.value) {
    if (issue.status === 'ignored') continue;
    if (inWindow(issue.firstSeen, mark, to)) {
      notices.push({ kind: 'novo', at: issue.firstSeen, issue });
      continue;
    }
    if (issue.substatus !== 'regressed' || issue.firstSeen > to) continue;
    const regression = await sentry.lastRegression(issue.id);
    if (regression.kind === 'falha') {
      log.warn(`aviso de erros no Slack (${slug}): ${regression.message}`);
      return 'sentry';
    }
    if (regression.value !== undefined && inWindow(regression.value, mark, to)) {
      notices.push({ kind: 'voltou', at: regression.value, issue });
    }
  }
  notices.sort((a, b) => a.at.getTime() - b.at.getTime() || a.issue.id.localeCompare(b.issue.id));

  for (const notice of notices) {
    const part = await sentry.part(notice.issue.id);
    if (part.kind === 'falha') {
      log.warn(`aviso de erros no Slack (${slug}): ${part.message}`);
      return 'sentry';
    }
    const sent = await slack.post(noticeText(notice, part.value));
    if (sent.kind === 'falha') {
      log.warn(`aviso de ${notice.issue.shortId} não enviado: ${sent.message}`);
      return 'slack';
    }
    // A marca anda a cada aviso: a falha no próximo não repete este. Dois avisos no mesmo
    // milissegundo, com falha entre eles, perderiam o segundo: caso raro, aceito.
    await writeAlertMark(db, slug, notice.at);
    log.info(`aviso de ${notice.issue.shortId} (${notice.kind}) enviado ao Slack`);
  }
  await writeAlertMark(db, slug, to);
  return 'ok';
}
