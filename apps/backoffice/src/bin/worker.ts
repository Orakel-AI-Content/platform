import { run } from 'graphile-worker';

import { getDb } from '../db/client.ts';
import { resolveModel } from '../domain/generation/generate.ts';
import { recoverInterruptedInfraRuns, WORKER_INFRA_RECOVERY } from '../domain/infra/schedule.ts';
import { getEnv, getSentryAlertConfig, getZoneCheckEnv } from '../env.ts';
import { produceArticle } from '../domain/generator/client.ts';
import { workerCrontab, workerTasks } from '../jobs/task-lists.ts';
import { zoneCheckerFrom } from '../lib/cloudflare.ts';
import { createS3Client, s3ObjectStore } from '../lib/s3.ts';
import { sentryApi } from '../lib/sentry-api.ts';
import { slackWebhook } from '@orakel/monitoring/slack';
import { reportJobFailures } from '@orakel/monitoring/sentry';
import { runProcess } from './run-process.ts';

// backoffice-worker: jobs gerais (mídia, publicação agendada, geração) e, pelo cron, agregador da
// audiência, conferência da infra dos sites, aviso de erros no Slack e rodada diária da geração.
// Encerra com SIGTERM/SIGINT.
await runProcess('backoffice-worker', async (logger) => {
  const { pool, db } = getDb();
  // Esvaziamento da mídia (elo da remoção da infra) largado no meio: a execução fecha `falhou` e
  // a fila infra:<site> solta. Os elos do build-runner na mesma fila não são tocados.
  for (const run of await recoverInterruptedInfraRuns(db, WORKER_INFRA_RECOVERY)) {
    logger.warn(
      run,
      `remoção da infra de ${run.siteId} interrompida; execução ${run.runId} fechada`,
    );
  }
  const env = getEnv();
  // Aviso de erros no Slack (platform#993): desligado quando falta variável.
  const alertConfig = getSentryAlertConfig();
  if (alertConfig === undefined) logger.info('aviso de erros no Slack desligado: falta variável');
  // Rodada diária da geração (workspace#170): sem endereço ou credencial do motor, cada site
  // fecha a rodada com a falha do motor, e o log avisa na partida.
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = env;
  const generator = baseUrl !== undefined && token !== undefined ? { baseUrl, token } : null;
  if (generator === null) logger.warn('motor de geração não configurado: a rodada diária falhará');
  const runner = await run({
    pgPool: pool,
    taskList: workerTasks({
      db,
      store: s3ObjectStore(createS3Client(env)),
      generation: {
        model: resolveModel(env.LLM_MODEL, env.LLM_API_KEY),
        pricing: env.LLM_PRICING,
      },
      api: { url: env.GENERATOR_API_URL, token: env.GENERATOR_TOKEN },
      briefDispatch: {
        produce: generator && ((request) => produceArticle(generator, request)),
        pipelineId: env.GENERATOR_ARTICLE_PIPELINE,
      },
      zones: zoneCheckerFrom(getZoneCheckEnv()),
      // Um cliente do Sentry por projeto da lista, mesma organização e token (platform#1089).
      alerts: alertConfig && {
        projects: alertConfig.projects.map((project) => ({
          slug: project,
          sentry: sentryApi({ ...alertConfig, project }),
        })),
        slack: slackWebhook({ webhookUrl: alertConfig.webhookUrl }),
      },
    }),
    crontab: workerCrontab(env.GENERATION_ROUND_CRON),
    concurrency: 4,
  });
  // Falha definitiva de qualquer job vai ao Sentry (a repetida, não).
  reportJobFailures(runner.events);
  logger.info('backoffice-worker no ar');
  await runner.promise;
  await pool.end();
});
