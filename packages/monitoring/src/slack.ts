// Envio ao Incoming Webhook do Slack (platform#993). `fetch` puro: a falha volta como valor
// (`falha`), nunca como exceção. A URL do webhook é o segredo: nenhuma mensagem a repete.

/** Falha do provedor (mesmo formato do Backoffice); `transient` quando vale repetir. */
export type ProviderFailure = { kind: 'falha'; message: string; transient: boolean };

export type SlackResult = { kind: 'ok' } | ProviderFailure;

export interface SlackWebhook {
  /** Publica uma mensagem (mrkdwn) no canal do webhook. */
  post(text: string): Promise<SlackResult>;
}

const DEFAULT_TIMEOUT_MS = 10_000;

const failure = (message: string, transient: boolean): ProviderFailure => ({
  kind: 'falha',
  message,
  transient,
});

/** Texto escapado para o mrkdwn do Slack (`&`, `<` e `>`). */
export function slackEscape(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

type SlackOptions = {
  /** SLACK_WEBHOOK_URL. */
  webhookUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

export function slackWebhook(options: SlackOptions): SlackWebhook {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const { webhookUrl } = options;
  const scrub = (text: string) => text.replaceAll(webhookUrl, '***');

  return {
    async post(text) {
      let response: Response;
      try {
        response = await doFetch(webhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const detail =
          error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
            ? 'sem resposta no tempo limite'
            : scrub(String(error));
        return failure(`Slack indisponível: ${detail}`, true);
      }
      // O Slack responde `ok` em texto ou um código curto (`invalid_payload`, `no_service`…).
      const body = scrub((await response.text().catch(() => '')).slice(0, 100));
      if (response.ok) return { kind: 'ok' };
      const status = response.status;
      if (status === 404 || status === 403 || status === 410) {
        return failure(
          `O Slack recusou o webhook (${status} ${body}): o SLACK_WEBHOOK_URL foi revogado ou está errado`,
          false,
        );
      }
      return failure(`Slack respondeu ${status}: ${body}`, status === 429 || status >= 500);
    },
  };
}
