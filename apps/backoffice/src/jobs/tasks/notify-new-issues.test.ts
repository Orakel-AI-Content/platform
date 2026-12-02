import type { JobHelpers } from 'graphile-worker';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../db/client.ts';
import type { ProviderFailure } from '../../lib/cloudflare.ts';
import type { SentryApi, SentryIssue, SentryResult } from '../../lib/sentry-api.ts';
import type { SlackWebhook } from '@orakel/monitoring/slack';
import { createNotifyNewIssuesTask, NOTIFY_MARGIN_MS, noticeText } from './notify-new-issues.ts';

// A marca fica em memória; a tabela de verdade está no contrato (alert-mark.contract.test.ts).
const store = vi.hoisted(() => ({ mark: undefined as Date | undefined, writes: [] as Date[] }));
vi.mock('../../domain/alerts/mark.ts', () => ({
  readAlertMark: () => Promise.resolve(store.mark),
  writeAlertMark: (_db: unknown, at: Date) => {
    store.mark = at;
    store.writes.push(at);
    return Promise.resolve();
  },
}));

const db = {} as Db;
const T0 = Date.parse('2026-11-30T12:00:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000);
const ok = <T>(value: T): SentryResult<T> => ({ kind: 'ok', value });
const fail: ProviderFailure = { kind: 'falha', message: 'Sentry respondeu 502', transient: true };

beforeEach(() => {
  store.mark = at(0);
  store.writes = [];
});

function issue(id: string, extra: Partial<SentryIssue> = {}): SentryIssue {
  return {
    id,
    shortId: `BACKOFFICE-${id}`,
    title: `Error: falha ${id}`,
    culprit: 'src/jobs/x.ts',
    permalink: `https://orakel.sentry.io/issues/${id}/`,
    status: 'unresolved',
    substatus: 'new',
    firstSeen: at(1),
    lastSeen: at(2),
    ...extra,
  };
}

type World = {
  issues: SentryIssue[] | ProviderFailure;
  regressions?: Record<string, Date>;
  parts?: Record<string, string>;
  /** Ids cujo envio ao Slack falha. */
  slackFails?: string[];
};

function fakes(world: World) {
  const posted: string[] = [];
  const sentry: SentryApi = {
    issuesSeenSince: () =>
      Promise.resolve(Array.isArray(world.issues) ? ok(world.issues) : world.issues),
    unresolvedIssues: () => Promise.resolve(ok([])),
    lastRegression: (id) => Promise.resolve(ok(world.regressions?.[id])),
    part: (id) => Promise.resolve(ok(world.parts?.[id] ?? 'worker')),
  };
  const slack: SlackWebhook = {
    post(text) {
      if (world.slackFails?.some((id) => text.includes(`BACKOFFICE-${id}:`))) {
        return Promise.resolve({ kind: 'falha', message: 'Slack respondeu 500', transient: true });
      }
      posted.push(text);
      return Promise.resolve({ kind: 'ok' });
    },
  };
  return { sentry, slack, posted };
}

/** Roda a task às `minutes` depois de T0 (a janela termina 1 min antes). */
async function run(world: World, minutes = 6, alerts = true) {
  const { sentry, slack, posted } = fakes(world);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const task = createNotifyNewIssuesTask({
    db,
    alerts: alerts ? { sentry, slack } : undefined,
    now: () => at(minutes),
  });
  await task({}, { logger } as unknown as JobHelpers);
  return { posted, logger };
}

const ids = (posted: string[]) => posted.map((text) => /BACKOFFICE-(\d+):/.exec(text)?.[1]);

describe('notify-new-issues', () => {
  it('avisa o problema novo uma vez e leva a marca ao fim da janela', async () => {
    const { posted } = await run({ issues: [issue('1')] });
    expect(ids(posted)).toEqual(['1']);
    expect(store.mark).toEqual(new Date(at(6).getTime() - NOTIFY_MARGIN_MS));

    // O mesmo erro repetindo (lastSeen andando) não gera outro aviso.
    const again = await run({ issues: [issue('1', { lastSeen: at(9) })] }, 11);
    expect(again.posted).toEqual([]);
  });

  it('o aviso traz parte, quando, mensagem e link', async () => {
    const { posted } = await run({ issues: [issue('1')], parts: { '1': 'build-runner' } });
    expect(posted[0]).toContain('Problema novo');
    expect(posted[0]).toContain('build-runner');
    expect(posted[0]).toContain('30/11/2026, 09:01');
    expect(posted[0]).toContain(
      '<https://orakel.sentry.io/issues/1/|BACKOFFICE-1: Error: falha 1>',
    );
  });

  it('avisa o problema que voltou, uma vez só enquanto segue regredido', async () => {
    const regressed = issue('7', { firstSeen: at(-600), substatus: 'regressed' });
    const first = await run({ issues: [regressed], regressions: { '7': at(3) } });
    expect(ids(first.posted)).toEqual(['7']);
    expect(first.posted[0]).toContain('Problema que voltou');

    const later = await run(
      { issues: [{ ...regressed, lastSeen: at(8) }], regressions: { '7': at(3) } },
      11,
    );
    expect(later.posted).toEqual([]);

    // Resolvido de novo e voltou outra vez: aviso novo.
    const back = await run(
      { issues: [{ ...regressed, lastSeen: at(14) }], regressions: { '7': at(13) } },
      16,
    );
    expect(ids(back.posted)).toEqual(['7']);
  });

  it('ignora o que é de antes da marca, o que ainda está na folga e o problema arquivado', async () => {
    const { posted } = await run({
      issues: [
        issue('1', { firstSeen: at(-1) }),
        issue('2', { firstSeen: at(5.5) }),
        issue('3', { status: 'ignored' }),
        issue('4', { firstSeen: at(-60), substatus: 'regressed' }),
      ],
      regressions: { '4': at(-2) },
    });
    expect(posted).toEqual([]);

    // O que estava na folga sai na execução seguinte.
    const next = await run({ issues: [issue('2', { firstSeen: at(5.5) })] }, 11);
    expect(ids(next.posted)).toEqual(['2']);
  });

  it('envia em ordem; falha do Slack no meio para, e a seguinte manda só o que faltou', async () => {
    const issues = [issue('3', { firstSeen: at(3) }), issue('1'), issue('2', { firstSeen: at(2) })];
    const broken = await run({ issues, slackFails: ['2'] });
    expect(ids(broken.posted)).toEqual(['1']);
    expect(store.mark).toEqual(at(1));
    expect(broken.logger.warn).toHaveBeenCalledWith(expect.stringContaining('BACKOFFICE-2'));

    const retry = await run({ issues }, 11);
    expect(ids(retry.posted)).toEqual(['2', '3']);
  });

  it('falha do Sentry não envia nem move a marca', async () => {
    const { posted, logger } = await run({ issues: fail });
    expect(posted).toEqual([]);
    expect(store.writes).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('502'));
  });

  it('primeira execução cria a marca sem avisar o passado', async () => {
    store.mark = undefined;
    const { posted } = await run({ issues: [issue('1', { firstSeen: at(-60) })] });
    expect(posted).toEqual([]);
    expect(store.mark).toEqual(new Date(at(6).getTime() - NOTIFY_MARGIN_MS));
  });

  it('desligado (falta variável), não consulta nada', async () => {
    const { posted } = await run({ issues: [issue('1')] }, 6, false);
    expect(posted).toEqual([]);
    expect(store.writes).toEqual([]);
  });
});

describe('noticeText', () => {
  it('escapa a mensagem do erro e diz quando falta a parte', () => {
    const text = noticeText(
      { kind: 'novo', at: at(0), issue: issue('1', { title: 'a < b & c', culprit: '' }) },
      undefined,
    );
    expect(text).toContain('parte desconhecida');
    expect(text).toContain('BACKOFFICE-1: a &lt; b &amp; c');
    expect(text.split('\n')).toHaveLength(2);
  });
});
