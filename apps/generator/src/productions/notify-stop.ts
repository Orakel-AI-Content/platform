// Aviso no Slack da produção que parou (workspace#187, platform#1093).
//
// O motor gasta dinheiro em segundo plano: toda parada (tentativas esgotadas, teto de custo ou
// falta de progresso) publica um aviso no canal de alertas, pelo mesmo Incoming Webhook do aviso
// de erros do Backoffice (SLACK_WEBHOOK_URL). Os três pontos que gravam a parada (stop.ts,
// run-stage.ts e recover.ts) chamam o aviso depois do commit, e só quando o UPDATE condicional
// (`state = 'running'`) parou a produção: é isso que garante um aviso por parada, e a tentativa
// que ainda vai se repetir nunca chega aqui.
//
// O aviso leva o site, a etapa (quando conhecida), o motivo e o id da produção; nunca o pedido
// (pauta, anexos, instruções) nem a URL do webhook. Não vai ao Sentry: o teto de custo não é
// erro. Falha do Slack só fica no log: nunca lança, e a parada já está gravada.
import { slackEscape, type SlackWebhook } from '@orakel/monitoring/slack';
import type { Logger } from 'pino';

import type { StopReason } from '../db/schema.ts';

export type StoppedProduction = {
  productionId: number;
  siteId: string;
  reason: StopReason;
  /** A etapa em que parou, quando o ponto da parada a conhece. */
  stage?: string;
};

/** Avisa a parada; nunca lança. */
export type NotifyStop = (stopped: StoppedProduction) => Promise<void>;

const REASONS: Record<StopReason, string> = {
  attempts_exhausted: 'a etapa esgotou as tentativas',
  cost_ceiling: 'passou do teto de custo por artigo',
  stalled: 'ficou sem progresso além do prazo',
};

/** Texto do aviso (mrkdwn): site, etapa, motivo e produção. */
export function stopNoticeText({ productionId, siteId, reason, stage }: StoppedProduction): string {
  const lines = [
    `:octagonal_sign: *Produção parada* · ${slackEscape(siteId)}`,
    `Motivo: ${REASONS[reason]}`,
  ];
  if (stage !== undefined) lines.push(`Etapa: ${slackEscape(stage)}`);
  lines.push(`Produção ${String(productionId)}`);
  return lines.join('\n');
}

/** Aviso desligado (sem SLACK_WEBHOOK_URL): não faz nada. */
export const noStopNotice: NotifyStop = () => Promise.resolve();

/** Publica o aviso no webhook; a falha (valor ou exceção) vira log. */
export function createStopNotifier(slack: SlackWebhook, logger: Logger): NotifyStop {
  return async (stopped) => {
    const context = { productionId: stopped.productionId, reason: stopped.reason };
    try {
      const result = await slack.post(stopNoticeText(stopped));
      if (result.kind === 'ok') return;
      logger.error(
        { ...context, transient: result.transient, detail: result.message },
        'não foi possível avisar no Slack a produção parada',
      );
    } catch (error) {
      logger.error(
        { ...context, err: error },
        'não foi possível avisar no Slack a produção parada',
      );
    }
  };
}
