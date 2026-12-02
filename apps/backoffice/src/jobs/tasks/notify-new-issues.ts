import type { Task } from 'graphile-worker';

import type { Db } from '../../db/client.ts';
import { readAlertMark, writeAlertMark } from '../../domain/alerts/mark.ts';
import type { SentryApi, SentryIssue } from '../../lib/sentry-api.ts';
import { slackEscape, type SlackWebhook } from '@orakel/monitoring/slack';

export const NOTIFY_NEW_ISSUES_TASK = 'notify-new-issues';

/** Folga para o atraso de indexação do Sentry: a janela termina um pouco antes de agora. */
export const NOTIFY_MARGIN_MS = 60_000;

export type NotifyNewIssuesTaskDeps = {
  db: Db;
  /** Clientes do Sentry e do Slack; ausentes quando falta variável (aviso desligado). */
  alerts?: { sentry: SentryApi; slack: SlackWebhook };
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

/**
 * Aviso no Slack de problema novo ou que voltou no Sentry (platform#993), pelo cron a cada 5
 * minutos. Janela `(marca, agora − folga]`: novo é `firstSeen` na janela; voltou é a regressão
 * mais recente (atividade `set_regression`) na janela, o que não repete o aviso enquanto o
 * problema segue regredido. Os avisos saem em ordem e a marca avança a cada um enviado; falha
 * do Sentry ou do Slack fica no log, sem lançar, e a próxima execução retoma do último enviado.
 * Sem marca (primeira execução), ela nasce no fim da janela, sem avisar o passado.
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
    const mark = await readAlertMark(deps.db);
    if (mark === undefined) {
      await writeAlertMark(deps.db, to);
      log.info(`aviso de erros no Slack começa em ${to.toISOString()}`);
      return;
    }
    if (to <= mark) return;

    const listed = await alerts.sentry.issuesSeenSince(mark);
    if (listed.kind === 'falha') {
      log.warn(`aviso de erros no Slack: ${listed.message}`);
      return;
    }

    const notices: IssueNotice[] = [];
    for (const issue of listed.value) {
      if (issue.status === 'ignored') continue;
      if (inWindow(issue.firstSeen, mark, to)) {
        notices.push({ kind: 'novo', at: issue.firstSeen, issue });
        continue;
      }
      if (issue.substatus !== 'regressed' || issue.firstSeen > to) continue;
      const regression = await alerts.sentry.lastRegression(issue.id);
      if (regression.kind === 'falha') {
        log.warn(`aviso de erros no Slack: ${regression.message}`);
        return;
      }
      if (regression.value !== undefined && inWindow(regression.value, mark, to)) {
        notices.push({ kind: 'voltou', at: regression.value, issue });
      }
    }
    notices.sort((a, b) => a.at.getTime() - b.at.getTime() || a.issue.id.localeCompare(b.issue.id));

    for (const notice of notices) {
      const part = await alerts.sentry.part(notice.issue.id);
      if (part.kind === 'falha') {
        log.warn(`aviso de erros no Slack: ${part.message}`);
        return;
      }
      const sent = await alerts.slack.post(noticeText(notice, part.value));
      if (sent.kind === 'falha') {
        log.warn(`aviso de ${notice.issue.shortId} não enviado: ${sent.message}`);
        return;
      }
      // A marca anda a cada aviso: a falha no próximo não repete este. Dois avisos no mesmo
      // milissegundo, com falha entre eles, perderiam o segundo: caso raro, aceito.
      await writeAlertMark(deps.db, notice.at);
      log.info(`aviso de ${notice.issue.shortId} (${notice.kind}) enviado ao Slack`);
    }
    await writeAlertMark(deps.db, to);
  };
}
