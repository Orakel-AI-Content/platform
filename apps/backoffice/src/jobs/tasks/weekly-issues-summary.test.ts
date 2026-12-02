import type { JobHelpers } from 'graphile-worker';
import { describe, expect, it, vi } from 'vitest';

import type { ProviderFailure } from '../../lib/cloudflare.ts';
import type { OpenSentryIssue, SentryApi, SentryResult } from '../../lib/sentry-api.ts';
import type { SlackResult, SlackWebhook } from '@orakel/monitoring/slack';
import {
  createWeeklyIssuesSummaryTask,
  SUMMARY_MAX_ISSUES,
  summaryText,
  unresolvedListUrl,
} from './weekly-issues-summary.ts';

// Segunda-feira, 12h UTC: 9h em São Paulo.
const MONDAY = new Date('2026-12-07T12:00:00Z');
const ok = <T>(value: T): SentryResult<T> => ({ kind: 'ok', value });
const fail: ProviderFailure = { kind: 'falha', message: 'Sentry respondeu 502', transient: true };

function issue(id: string, count: number, extra: Partial<OpenSentryIssue> = {}): OpenSentryIssue {
  return {
    id,
    shortId: `BACKOFFICE-${id}`,
    title: `Error: falha ${id}`,
    culprit: 'src/jobs/x.ts',
    permalink: `https://orakel.sentry.io/issues/${id}/`,
    status: 'unresolved',
    substatus: 'ongoing',
    firstSeen: new Date('2026-11-01T00:00:00Z'),
    lastSeen: new Date('2026-12-06T00:00:00Z'),
    count,
    ...extra,
  };
}

type World = {
  issues: OpenSentryIssue[] | ProviderFailure;
  parts?: Record<string, string>;
  partFails?: boolean;
  slack?: SlackResult;
  /** Segundo projeto da lista (platform#1089), com os abertos e as partes dele. */
  generator?: { issues: OpenSentryIssue[] | ProviderFailure; parts?: Record<string, string> };
};

function fakeSentry(
  issues: OpenSentryIssue[] | ProviderFailure,
  parts: Record<string, string> | undefined,
  partFails = false,
) {
  const unresolvedIssues = vi.fn(() =>
    Promise.resolve(Array.isArray(issues) ? ok(issues) : issues),
  );
  const part = vi.fn((id: string) =>
    Promise.resolve(partFails ? fail : ok<string | undefined>(parts?.[id])),
  );
  const sentry: SentryApi = {
    issuesSeenSince: vi.fn(),
    lastRegression: vi.fn(),
    unresolvedIssues,
    part,
  };
  return { sentry, unresolvedIssues, part };
}

async function run(world: World, alerts = true) {
  const posted: string[] = [];
  const backoffice = fakeSentry(world.issues, world.parts, world.partFails);
  const projects = [{ slug: 'backoffice', sentry: backoffice.sentry }];
  if (world.generator !== undefined) {
    const generator = fakeSentry(world.generator.issues, world.generator.parts);
    projects.push({ slug: 'generator', sentry: generator.sentry });
  }
  const post = vi.fn((text: string) => {
    posted.push(text);
    return Promise.resolve(world.slack ?? { kind: 'ok' as const });
  });
  const slack: SlackWebhook = { post };
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const task = createWeeklyIssuesSummaryTask({
    alerts: alerts ? { projects, slack } : undefined,
    now: () => MONDAY,
  });
  await task({}, { logger } as unknown as JobHelpers);
  const { unresolvedIssues, part } = backoffice;
  return { posted, unresolvedIssues, part, post };
}

describe('weekly-issues-summary', () => {
  it('publica uma mensagem com a parte, o título, a contagem e o link de cada problema', async () => {
    const { posted } = await run({
      issues: [issue('1', 3), issue('2', 150)],
      parts: { '1': 'web', '2': 'worker' },
    });

    expect(posted).toHaveLength(1);
    const lines = posted[0]?.split('\n') ?? [];
    expect(lines[0]).toBe(
      ':clipboard: *Resumo semanal dos problemas abertos* · 07/12/2026 · 2 problemas abertos',
    );
    expect(lines.slice(1)).toEqual([
      '• worker · <https://orakel.sentry.io/issues/2/|BACKOFFICE-2: Error: falha 2> · 150 ocorrências',
      '• web · <https://orakel.sentry.io/issues/1/|BACKOFFICE-1: Error: falha 1> · 3 ocorrências',
    ]);
  });

  it('sem problema aberto, publica a linha que diz isso', async () => {
    const { posted, part } = await run({ issues: [] });

    expect(posted).toEqual([
      ':clipboard: *Resumo semanal dos problemas abertos* · 07/12/2026\nNenhum problema aberto no Sentry.',
    ]);
    expect(part).not.toHaveBeenCalled();
  });

  it('sem as variáveis do aviso, não consulta nada nem publica', async () => {
    const { posted, unresolvedIssues, post } = await run({ issues: [issue('1', 1)] }, false);

    expect(posted).toEqual([]);
    expect(unresolvedIssues).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('problema sem a tag part aparece como parte desconhecida; texto escapado', async () => {
    const { posted } = await run({
      issues: [issue('1', 1, { title: 'Error: a < b & c' })],
    });

    expect(posted[0]).toContain(
      '• parte desconhecida · <https://orakel.sentry.io/issues/1/|BACKOFFICE-1: Error: a &lt; b &amp; c> · 1 ocorrência',
    );
  });

  it(`acima de ${SUMMARY_MAX_ISSUES}, lista os mais frequentes e fecha com "e mais N"`, async () => {
    const issues = Array.from({ length: SUMMARY_MAX_ISSUES + 3 }, (_, i) =>
      issue(String(i + 1), i + 1),
    );
    const { posted, part } = await run({ issues });

    const lines = posted[0]?.split('\n') ?? [];
    expect(lines).toHaveLength(1 + SUMMARY_MAX_ISSUES + 1);
    expect(lines[0]).toContain(`${SUMMARY_MAX_ISSUES + 3} problemas abertos`);
    expect(lines[1]).toContain('BACKOFFICE-53:');
    expect(lines[SUMMARY_MAX_ISSUES]).toContain('BACKOFFICE-4:');
    expect(lines.at(-1)).toBe(
      '… e mais 3 problemas: <https://orakel.sentry.io/issues/?query=is%3Aunresolved|lista no Sentry>',
    );
    expect(part).toHaveBeenCalledTimes(SUMMARY_MAX_ISSUES);
  });

  it('falha do Sentry na lista ou na parte lança, sem publicar', async () => {
    await expect(run({ issues: fail })).rejects.toThrow(/Sentry respondeu 502/);
    await expect(run({ issues: [issue('1', 1)], partFails: true })).rejects.toThrow(
      /Sentry respondeu 502/,
    );
  });

  it('junta os abertos dos projetos numa mensagem, pela contagem, com a parte de cada um', async () => {
    const { posted } = await run({
      issues: [issue('1', 3)],
      parts: { '1': 'web' },
      generator: {
        issues: [issue('9', 40, { shortId: 'GENERATOR-9' })],
        parts: { '9': 'generator' },
      },
    });
    const lines = posted[0]?.split('\n') ?? [];
    expect(lines[0]).toContain('2 problemas abertos');
    expect(lines.slice(1)).toEqual([
      '• generator · <https://orakel.sentry.io/issues/9/|GENERATOR-9: Error: falha 9> · 40 ocorrências',
      '• web · <https://orakel.sentry.io/issues/1/|BACKOFFICE-1: Error: falha 1> · 3 ocorrências',
    ]);
  });

  it('falha do Sentry em um dos projetos lança, dizendo qual', async () => {
    const generator = { issues: fail };
    await expect(run({ issues: [issue('1', 1)], generator })).rejects.toThrow(/generator.*502/);
  });

  it('falha do Slack lança, para o Graphile repetir', async () => {
    await expect(
      run({
        issues: [issue('1', 1)],
        slack: { kind: 'falha', message: 'Slack respondeu 500', transient: true },
      }),
    ).rejects.toThrow(/Slack respondeu 500/);
  });
});

describe('summaryText e unresolvedListUrl', () => {
  it('corta título longo', () => {
    const text = summaryText(
      [{ issue: issue('1', 2, { title: 'x'.repeat(400) }), part: 'web' }],
      MONDAY,
    );

    expect(text).toContain(`BACKOFFICE-1: ${'x'.repeat(149)}…>`);
  });

  it('lista dos abertos a partir do link de um problema', () => {
    expect(unresolvedListUrl('https://orakel.sentry.io/issues/42/')).toBe(
      'https://orakel.sentry.io/issues/?query=is%3Aunresolved',
    );
  });
});
