import * as Sentry from '@sentry/node';
import type { ErrorEvent, NodeOptions } from '@sentry/node';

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
