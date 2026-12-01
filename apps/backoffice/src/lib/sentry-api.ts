// Problemas do projeto no Sentry (platform#993), só no backoffice-worker: a fonte do aviso de
// erros no Slack. `fetch` puro, no molde do lib/cloudflare.ts: a falha volta como valor
// (`falha`), nunca como exceção, e o token só vai no cabeçalho, nunca numa mensagem.
// O agrupamento dos erros iguais, a contagem e o "resolvido" são do Sentry.

import type { ProviderFailure } from './cloudflare.ts';

/** Problema (issue) do Sentry, só com o que o aviso usa. */
export type SentryIssue = {
  id: string;
  shortId: string;
  title: string;
  culprit: string;
  permalink: string;
  /** `unresolved`, `resolved` ou `ignored`. */
  status: string;
  /** `new`, `ongoing`, `regressed`, `escalating`… ou `null`. */
  substatus: string | null;
  firstSeen: Date;
  lastSeen: Date;
};

/** Problema ainda aberto, com o total de ocorrências (`count`) para o resumo semanal. */
export type OpenSentryIssue = SentryIssue & { count: number };

export type SentryResult<T> = { kind: 'ok'; value: T } | ProviderFailure;

export interface SentryApi {
  /** Problemas com evento depois de `since` (todas as páginas). */
  issuesSeenSince(since: Date): Promise<SentryResult<SentryIssue[]>>;
  /**
   * Problemas não resolvidos do projeto (`is:unresolved`: sem os resolvidos e os arquivados),
   * dos mais frequentes para os menos, com a contagem (todas as páginas).
   */
  unresolvedIssues(): Promise<SentryResult<OpenSentryIssue[]>>;
  /** Instante da regressão mais recente do problema (atividade `set_regression`), se houver. */
  lastRegression(issueId: string): Promise<SentryResult<Date | undefined>>;
  /** Valor mais frequente da tag `part` (web, worker, build-runner), se houver. */
  part(issueId: string): Promise<SentryResult<string | undefined>>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
/** Teto de páginas de 100 por consulta: nem o cron de 5 min nem o resumo deveriam ver mais. */
const MAX_PAGES = 10;

type SentryOptions = {
  /** Host da região da conta (SENTRY_API_URL): `https://sentry.io` ou `https://de.sentry.io`. */
  apiUrl: string;
  /** Token de leitura (SENTRY_API_TOKEN): `event:read` e `project:read`. */
  token: string;
  org: string;
  project: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

const failure = (message: string, transient: boolean): ProviderFailure => ({
  kind: 'falha',
  message,
  transient,
});

/**
 * Data da busca do Sentry (`AAAA-MM-DDTHH:MM:SS`, UTC), arredondada para baixo no segundo: o
 * filtro exato, em milissegundos, é de quem chama.
 */
export function searchDate(at: Date): string {
  return at.toISOString().slice(0, 19);
}

/** Cursor da próxima página no cabeçalho `Link`, só quando o Sentry diz que há resultados. */
export function nextCursor(link: string | null): string | undefined {
  if (!link) return undefined;
  for (const part of link.split(',')) {
    if (!/rel="next"/.test(part) || !/results="true"/.test(part)) continue;
    return /cursor="([^"]+)"/.exec(part)?.[1];
  }
  return undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function date(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

/** Converte um item da lista; `undefined` quando falta campo essencial. */
function toIssue(raw: unknown): SentryIssue | undefined {
  const item = raw as Record<string, unknown> | null;
  const id = str(item?.id);
  const title = str(item?.title);
  const permalink = str(item?.permalink);
  const firstSeen = date(item?.firstSeen);
  const lastSeen = date(item?.lastSeen);
  if (!id || !title || !permalink || !firstSeen || !lastSeen) return undefined;
  return {
    id,
    shortId: str(item?.shortId) ?? id,
    title,
    culprit: str(item?.culprit) ?? '',
    permalink,
    status: str(item?.status) ?? 'unresolved',
    substatus: str(item?.substatus) ?? null,
    firstSeen,
    lastSeen,
  };
}

/** Total de ocorrências: o Sentry manda `count` como texto (`"150"`). */
function count(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function toOpenIssue(raw: unknown): OpenSentryIssue | undefined {
  const issue = toIssue(raw);
  const total = count((raw as Record<string, unknown> | null)?.count);
  return issue === undefined || total === undefined ? undefined : { ...issue, count: total };
}

export function sentryApi(options: SentryOptions): SentryApi {
  const base = options.apiUrl.replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const { token, org, project } = options;
  const scrub = (text: string) => text.replaceAll(token, '***');

  type Ok = { kind: 'ok'; body: unknown; link: string | null };

  async function get(url: URL, what: string, notFoundOk = false): Promise<Ok | ProviderFailure> {
    let response: Response;
    try {
      response = await doFetch(url, {
        headers: { accept: 'application/json', authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const text =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
          ? 'sem resposta no tempo limite'
          : String(error);
      return failure(`Sentry indisponível (${what}): ${scrub(text)}`, true);
    }
    const text = await response.text().catch(() => '');
    const status = response.status;
    if (status === 404 && notFoundOk) return { kind: 'ok', body: undefined, link: null };
    if (status === 429 || status >= 500) {
      return failure(`Sentry respondeu ${status} (${what})`, true);
    }
    if (status === 401) {
      return failure(
        'O Sentry recusou a credencial: o SENTRY_API_TOKEN está inválido ou expirou',
        false,
      );
    }
    if (status === 403) {
      return failure(
        'A credencial do Sentry não tem permissão: o SENTRY_API_TOKEN precisa de event:read e project:read',
        false,
      );
    }
    if (!response.ok) {
      return failure(`Sentry respondeu ${status} (${what}): ${scrub(text.slice(0, 200))}`, false);
    }
    try {
      return { kind: 'ok', body: JSON.parse(text) as unknown, link: response.headers.get('link') };
    } catch {
      return failure(`Resposta inesperada do Sentry (${what}): JSON inválido`, false);
    }
  }

  const issueUrl = (issueId: string, suffix = '') =>
    new URL(
      `${base}/api/0/organizations/${encodeURIComponent(org)}/issues/${encodeURIComponent(issueId)}/${suffix}`,
    );

  /** Lista de problemas do projeto, todas as páginas; item incompleto é resposta inesperada. */
  async function listIssues<T>(
    params: Record<string, string>,
    convert: (raw: unknown) => T | undefined,
  ): Promise<SentryResult<T[]>> {
    const issues: T[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = new URL(
        `${base}/api/0/projects/${encodeURIComponent(org)}/${encodeURIComponent(project)}/issues/`,
      );
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      url.searchParams.set('statsPeriod', '');
      url.searchParams.set('limit', '100');
      if (cursor) url.searchParams.set('cursor', cursor);
      const result = await get(url, 'lista de problemas');
      if (result.kind === 'falha') return result;
      if (!Array.isArray(result.body)) {
        return failure('Resposta inesperada do Sentry (lista de problemas): não é lista', false);
      }
      for (const raw of result.body) {
        const issue = convert(raw);
        if (issue === undefined) {
          return failure(
            'Resposta inesperada do Sentry (lista de problemas): item incompleto',
            false,
          );
        }
        issues.push(issue);
      }
      cursor = nextCursor(result.link);
      if (cursor === undefined) return { kind: 'ok', value: issues };
    }
    return failure(`Mais de ${MAX_PAGES * 100} problemas na lista`, false);
  }

  return {
    issuesSeenSince(since) {
      return listIssues({ query: `lastSeen:>=${searchDate(since)}` }, toIssue);
    },

    unresolvedIssues() {
      return listIssues({ query: 'is:unresolved', sort: 'freq' }, toOpenIssue);
    },

    async lastRegression(issueId) {
      const result = await get(issueUrl(issueId), `problema ${issueId}`);
      if (result.kind === 'falha') return result;
      const activity = (result.body as { activity?: unknown } | null)?.activity;
      if (!Array.isArray(activity)) {
        return failure(`Resposta inesperada do Sentry (problema ${issueId}): sem atividade`, false);
      }
      let latest: Date | undefined;
      for (const raw of activity) {
        const item = raw as { type?: unknown; dateCreated?: unknown } | null;
        if (item?.type !== 'set_regression') continue;
        const at = date(item.dateCreated);
        if (at !== undefined && (latest === undefined || at > latest)) latest = at;
      }
      return { kind: 'ok', value: latest };
    },

    async part(issueId) {
      // 404: o problema não tem a tag (erro anterior à #990).
      const result = await get(
        issueUrl(issueId, 'tags/part/'),
        `parte do problema ${issueId}`,
        true,
      );
      if (result.kind === 'falha') return result;
      const top = (result.body as { topValues?: unknown } | undefined)?.topValues;
      const first = Array.isArray(top) ? (top[0] as { value?: unknown } | undefined) : undefined;
      return { kind: 'ok', value: str(first?.value) };
    },
  };
}
