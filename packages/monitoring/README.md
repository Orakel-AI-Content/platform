# @orakel/monitoring

Monitoramento dos processos Node do Backoffice e do motor de geração, nas contas que já
existem: Sentry (região UE), Slack e Healthchecks.io. Um subcaminho por módulo.

| Subcaminho                     | Conteúdo                                                                                                                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@orakel/monitoring/sentry`    | `scrubEvent` (tira cabeçalhos, cookies, corpo, query e usuário), `sentryOptions` e `initSentry` (com filtro opcional do processo), `reportToSentry` e `reportJobFailures` (Graphile) |
| `@orakel/monitoring/slack`     | `slackWebhook` (publica no Incoming Webhook, falha como valor) e `slackEscape` (mrkdwn)                                                                                              |
| `@orakel/monitoring/heartbeat` | `pingHeartbeat` (POST em `<base>/<nome>`; sem base não faz nada; nunca lança)                                                                                                        |

```ts
import { initSentry, reportJobFailures } from '@orakel/monitoring/sentry';
import { slackWebhook } from '@orakel/monitoring/slack';
import { pingHeartbeat } from '@orakel/monitoring/heartbeat';

initSentry('backoffice-worker', env.SENTRY_DSN); // desligado sem DSN
reportJobFailures(runner.events); // falha definitiva de job, num ponto só

const result = await slackWebhook({ webhookUrl }).post('texto');
if (result.kind === 'falha' && result.transient) retryLater();

await pingHeartbeat(env.HEARTBEAT_BASE_URL, 'worker');
```

Comandos (nesta pasta): `pnpm test` · `pnpm lint` · `pnpm typecheck`.
