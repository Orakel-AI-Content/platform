// Filtro do motor no Sentry (platform#1091), depois do scrubEvent do @orakel/monitoring. O texto
// da pauta, dos anexos, do perfil e do prompt muda a cada produção e pode vir dentro de um erro
// (o APICallError do AI SDK carrega o corpo da requisição; um erro de validação repete o valor).
// Como não dá para procurar o que não se conhece, o evento não leva mensagem livre: cada exceção
// fica com o tipo, o stack e as marcas, e o detalhe segue só no log do pino.
import type { ErrorEvent, EventHint } from '@orakel/monitoring/sentry';

/** Texto que toma o lugar da mensagem de cada erro enviado ao Sentry. */
export const OMITTED_MESSAGE =
  'mensagem omitida pelo motor (pode conter conteúdo da produção); o detalhe está no log';

/** Dados extras que a falha de job leva (`reportJobFailures`); nenhum carrega conteúdo. */
const KEPT_EXTRA = ['jobId', 'attempts', 'maxAttempts'] as const;

/**
 * Erro com mensagem fixa, escrita no código, sem nada da produção: a única cuja mensagem vai
 * inteira ao Sentry (o erro de teste de diagnóstico).
 */
export class FixedMessageError extends Error {
  override name = 'FixedMessageError';
}

/**
 * Tira do evento toda mensagem livre: a de cada exceção (inclusive as encadeadas em `cause`), a
 * mensagem solta, os breadcrumbs e os extras fora da lista. A exceção de origem que é um
 * `FixedMessageError` mantém a mensagem.
 */
export function generatorEventFilter(event: ErrorEvent, hint: EventHint): ErrorEvent {
  const values = event.exception?.values ?? [];
  // O Sentry põe a exceção capturada por último; as encadeadas em `cause` vêm antes.
  const top = values.at(-1);
  const keepTop = hint.originalException instanceof FixedMessageError;
  for (const value of values) {
    if (!(keepTop && value === top) && value.value !== undefined) value.value = OMITTED_MESSAGE;
    for (const frame of value.stacktrace?.frames ?? []) delete frame.vars;
  }
  if (event.message !== undefined) event.message = OMITTED_MESSAGE;
  delete event.logentry;
  delete event.breadcrumbs;
  if (event.extra !== undefined) {
    const extra = event.extra;
    event.extra = Object.fromEntries(
      KEPT_EXTRA.filter((key) => key in extra).map((key) => [key, extra[key]]),
    );
  }
  return event;
}
