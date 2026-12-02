import type { SlackResult, SlackWebhook } from '@orakel/monitoring/slack';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createStopNotifier, noStopNotice, stopNoticeText } from './notify-stop.ts';

function recordingLogger() {
  const lines: Record<string, unknown>[] = [];
  const logger = pino(
    { level: 'debug' },
    { write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) },
  );
  return { logger, lines };
}

function fakeSlack(answer: SlackResult | Error) {
  const posted: string[] = [];
  const slack: SlackWebhook = {
    post: (text) => {
      posted.push(text);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  return { slack, posted };
}

describe('stopNoticeText', () => {
  it('tentativas esgotadas: site, motivo, etapa e produção', () => {
    expect(
      stopNoticeText({
        productionId: 7,
        siteId: 'jardim',
        reason: 'attempts_exhausted',
        stage: 'intro',
      }),
    ).toBe(
      [
        ':octagonal_sign: *Produção parada* · jardim',
        'Motivo: a etapa esgotou as tentativas',
        'Etapa: intro',
        'Produção 7',
      ].join('\n'),
    );
  });

  it('teto de custo: cita o teto', () => {
    const text = stopNoticeText({
      productionId: 8,
      siteId: 'jardim',
      reason: 'cost_ceiling',
      stage: 'assemble',
    });
    expect(text).toContain('jardim');
    expect(text).toContain('Motivo: passou do teto de custo por artigo');
    expect(text).toContain('Etapa: assemble');
  });

  it('falta de progresso: site e motivo, sem etapa', () => {
    const text = stopNoticeText({ productionId: 9, siteId: 'jardim', reason: 'stalled' });
    expect(text).toContain('jardim');
    expect(text).toContain('Motivo: ficou sem progresso além do prazo');
    expect(text).not.toContain('Etapa');
  });

  it('escapa o site para o mrkdwn', () => {
    expect(stopNoticeText({ productionId: 1, siteId: '<!channel>&', reason: 'stalled' })).toContain(
      '&lt;!channel&gt;&amp;',
    );
  });
});

describe('createStopNotifier', () => {
  const stopped = { productionId: 7, siteId: 'jardim', reason: 'cost_ceiling' } as const;

  it('publica um aviso por chamada', async () => {
    const { slack, posted } = fakeSlack({ kind: 'ok' });
    const { logger, lines } = recordingLogger();
    await createStopNotifier(slack, logger)(stopped);
    expect(posted).toEqual([stopNoticeText(stopped)]);
    expect(lines.filter((line) => line.level === 50)).toEqual([]);
  });

  it('falha do Slack como valor fica no log, sem lançar', async () => {
    const { slack } = fakeSlack({
      kind: 'falha',
      message: 'Slack respondeu 500: x',
      transient: true,
    });
    const { logger, lines } = recordingLogger();
    await expect(createStopNotifier(slack, logger)(stopped)).resolves.toBeUndefined();
    expect(lines).toEqual([
      expect.objectContaining({
        level: 50,
        productionId: 7,
        reason: 'cost_ceiling',
        detail: 'Slack respondeu 500: x',
      }),
    ]);
  });

  it('exceção do cliente fica no log, sem lançar', async () => {
    const { slack } = fakeSlack(new Error('quebrou'));
    const { logger, lines } = recordingLogger();
    await expect(createStopNotifier(slack, logger)(stopped)).resolves.toBeUndefined();
    expect(lines).toEqual([expect.objectContaining({ level: 50, productionId: 7 })]);
  });

  it('desligado, não faz nada', async () => {
    await expect(noStopNotice(stopped)).resolves.toBeUndefined();
  });
});
