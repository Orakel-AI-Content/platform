import * as Sentry from '@sentry/node';
import type { ErrorEvent, NodeOptions } from '@sentry/node';
import type { WorkerEvents } from 'graphile-worker';

/**
 * Tira do evento o que identifica quem fez a requisição antes do envio ao Sentry: cabeçalhos
 * (inclusive o do Cloudflare Access), cookies, corpo, query string e usuário. Fica o caminho
 * da URL, para dizer qual rota falhou.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  delete event.user;
  const request = event.request;
  if (request) {
    delete request.headers;
    delete request.cookies;
    delete request.data;
    delete request.query_string;
    if (request.url) request.url = request.url.split(/[?#]/, 1)[0];
  }
  return event;
}

/**
 * Opções comuns aos três processos (web, worker, build-runner): parte como tag, coleta de dado
 * pessoal desligada (`dataCollection`, que substitui o `sendDefaultPii` no SDK 11 e coleta tudo
 * por padrão) e o filtro como segunda barreira.
 */
export function sentryOptions(part: string, dsn: string) {
  return {
    dsn,
    tracesSampleRate: 0,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
    initialScope: { tags: { part } },
    beforeSend: scrubEvent,
  } satisfies NodeOptions;
}

/** Parte de origem de um processo Node: o nome do serviço sem o prefixo `backoffice-`. */
export function partOf(service: string): string {
  return service.replace(/^backoffice-/, '');
}

/** Rastreio de erros nos processos Node (worker, build-runner). Desligado sem SENTRY_DSN. */
export function initSentry(service: string, dsn: string | undefined): void {
  if (!dsn) return;
  Sentry.init({ ...sentryOptions(partOf(service), dsn), serverName: service });
}

/** Falha definitiva a relatar: o erro original e as marcas que o Sentry mostra e deixa filtrar. */
export type FailureReport = {
  error: unknown;
  tags: Record<string, string>;
  extra?: Record<string, unknown>;
};

export type ReportFailure = (report: FailureReport) => void;

/** Envia ao Sentry; sem SENTRY_DSN o SDK não foi iniciado e a captura não faz nada. */
export const reportToSentry: ReportFailure = ({ error, tags, extra }) => {
  Sentry.captureException(error, { tags, ...(extra && { extra }) });
};

export type JobFailureOptions = {
  report?: ReportFailure;
  /** Erros que a própria task já relatou (ex.: o build, com site e estágio). */
  ignore?: (error: unknown) => boolean;
};

/**
 * Relata a falha definitiva de qualquer job do runner, num ponto só: o Graphile Worker emite
 * `job:failed` quando as tentativas se esgotam. A tentativa que ainda será repetida não chega
 * aqui. O payload não vai no evento (pode ter conteúdo); o nome da task e o id bastam.
 */
export function reportJobFailures(events: WorkerEvents, options: JobFailureOptions = {}): void {
  const report = options.report ?? reportToSentry;
  events.on('job:failed', ({ job, error }) => {
    if (options.ignore?.(error)) return;
    report({
      error,
      tags: { task: job.task_identifier },
      extra: { jobId: job.id, attempts: job.attempts, maxAttempts: job.max_attempts },
    });
  });
}
