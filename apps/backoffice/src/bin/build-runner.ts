import { availableParallelism } from 'node:os';

import { run } from 'graphile-worker';

import { getDb } from '../db/client.ts';
import type { BuildSettings } from '../domain/builds/plan.ts';
import { recoverInterruptedBuilds } from '../domain/builds/recover.ts';
import type { ContainerRuntime } from '../domain/builds/runtime.ts';
import { localDriver, tofuDriver, type InfraDriver } from '../domain/infra/drivers.ts';
import {
  BUILD_RUNNER_INFRA_RECOVERY,
  recoverInterruptedInfraRuns,
} from '../domain/infra/schedule.ts';
import { schedulePreviewReconcile } from '../domain/preview/preview.ts';
import { getBuildRunnerEnv, getEnv, type BuildRunnerEnv, type Env } from '../env.ts';
import {
  BUILD_RUNNER_CONCURRENCY,
  BUILD_RUNNER_CRONTAB,
  buildRunnerTasks,
} from '../jobs/task-lists.ts';
import { TransientBuildError } from '../jobs/tasks/build.ts';
import type { ReleaseDriver } from '../jobs/tasks/release-run.ts';
import { dockerRuntime } from '../lib/docker.ts';
import { workerRemoverFrom } from '../lib/cloudflare.ts';
import { githubClient } from '../lib/github.ts';
import { reportJobFailures } from '@orakel/monitoring/sentry';
import { runProcess } from './run-process.ts';

function settingsFrom(env: Env, runner: BuildRunnerEnv): BuildSettings {
  return {
    image: runner.SITE_BUILDER_IMAGE,
    ...(runner.SITE_BUILDER_TAG !== undefined && { defaultTag: runner.SITE_BUILDER_TAG }),
    exportNetwork: runner.BUILD_EXPORT_NETWORK,
    publishNetwork: runner.BUILD_PUBLISH_NETWORK,
    exportApiUrl: runner.BUILD_EXPORT_API_URL,
    exportBuildToken: env.EXPORT_BUILD_TOKEN,
    pageDropTolerance: runner.BUILD_PAGE_DROP_TOLERANCE,
    // O build-runner roda no mesmo host do daemon (socket local) e sem limite de CPU próprio.
    hostCpus: availableParallelism(),
    deploy:
      runner.DEPLOY_TARGET === 'local'
        ? { target: 'local', edgeLocalUrl: runner.EDGE_LOCAL_URL ?? '' }
        : {
            target: 'cloudflare',
            apiToken: runner.CLOUDFLARE_API_TOKEN ?? '',
            accountId: runner.CLOUDFLARE_ACCOUNT_ID ?? '',
          },
    s3: {
      endpoint: env.S3_ENDPOINT,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  };
}

/** Driver da release (ADR 0023 da raiz); o env já recusa `github` sem o PAT. */
function releaseDriverFrom(runner: BuildRunnerEnv): ReleaseDriver {
  if (runner.RELEASE_DRIVER === 'local') return { kind: 'local' };
  if (runner.GITHUB_RELEASE_TOKEN === undefined) {
    throw new Error('RELEASE_DRIVER=github sem GITHUB_RELEASE_TOKEN');
  }
  return {
    kind: 'github',
    github: githubClient({
      token: runner.GITHUB_RELEASE_TOKEN,
      repository: runner.GITHUB_RELEASE_REPOSITORY,
    }),
  };
}

/**
 * Driver da infra do site (ADR 0027 da raiz); o env já recusa `tofu` sem a tag, a conta, a caixa
 * central ou os segredos. Só o container do infra-runner recebe essa entrada.
 */
function infraDriverFrom(runner: BuildRunnerEnv, runtime: ContainerRuntime): InfraDriver {
  if (runner.INFRA_DRIVER === 'local') {
    return localDriver({
      ...(runner.INFRA_LOCAL_FAIL_STEP !== undefined && { failStep: runner.INFRA_LOCAL_FAIL_STEP }),
      ...(runner.INFRA_LOCAL_DRIFT_SITES !== undefined && {
        driftSites: runner.INFRA_LOCAL_DRIFT_SITES,
      }),
    });
  }
  const required = (name: keyof BuildRunnerEnv): string => {
    const value = runner[name];
    if (typeof value !== 'string') throw new Error(`INFRA_DRIVER=tofu sem ${name}`);
    return value;
  };
  return tofuDriver({
    runtime,
    image: `${runner.INFRA_RUNNER_IMAGE}:${required('INFRA_RUNNER_TAG')}`,
    network: runner.BUILD_PUBLISH_NETWORK,
    env: {
      CLOUDFLARE_ACCOUNT_ID: required('CLOUDFLARE_ACCOUNT_ID'),
      EMAIL_FORWARD_TO: required('INFRA_EMAIL_FORWARD_TO'),
      CLOUDFLARE_INFRA_TOKEN: required('CLOUDFLARE_INFRA_TOKEN'),
      TOFU_STATE_ACCESS_KEY_ID: required('TOFU_STATE_ACCESS_KEY_ID'),
      TOFU_STATE_SECRET_ACCESS_KEY: required('TOFU_STATE_SECRET_ACCESS_KEY'),
      TOFU_STATE_PASSPHRASE: required('TOFU_STATE_PASSPHRASE'),
    },
  });
}

// build-runner (12.0, L3): builds, releases e a prévia, no máximo dois jobs simultâneos; a fila
// nomeada build:<site> garante um por vez por site. Cria os containers do site-builder pela
// API do Docker, sempre pelo docker-socket-proxy.
await runProcess('build-runner', async (logger) => {
  const runner = getBuildRunnerEnv();
  const { pool, db } = getDb();
  // Antes de pegar jobs: build ou rollback de um runner que morreu no meio da tentativa vira falha
  // transitória e a fila build:<site> é liberada (o Graphile Worker só a solta depois de 4 h).
  for (const build of await recoverInterruptedBuilds(db, runner.SITE_BUILDER_TAG)) {
    logger.warn(build, `${build.kind} de ${build.siteId} interrompido; fila liberada`);
  }
  // Plano, apply ou remoção do Worker largado no meio: a execução fecha `falhou` e a fila
  // infra:<site> solta. O esvaziamento da mídia, do backoffice-worker, não é tocado.
  for (const run of await recoverInterruptedInfraRuns(db, BUILD_RUNNER_INFRA_RECOVERY)) {
    logger.warn(run, `infra de ${run.siteId} interrompida; execução ${run.runId} fechada`);
  }
  // O container da prévia sobrevive ao build-runner (restart unless-stopped): a cada partida, a
  // reconciliação confere que ele está na versão corrente (ADR 0024 da raiz).
  await schedulePreviewReconcile(db);
  const env = getEnv();
  const runtime = dockerRuntime({
    host: runner.DOCKER_HOST,
    siteBuilderImage: runner.SITE_BUILDER_IMAGE,
    infraRunnerImage: runner.INFRA_RUNNER_IMAGE,
  });
  const worker = await run({
    pgPool: pool,
    taskList: buildRunnerTasks({
      db,
      runtime,
      settings: settingsFrom(env, runner),
      driver: releaseDriverFrom(runner),
      preview: {
        internalNetwork: runner.BUILD_INTERNAL_NETWORK,
        exportPreviewToken: env.EXPORT_PREVIEW_TOKEN,
      },
      infra: infraDriverFrom(runner, runtime),
      // Só o token de deploy; nunca vai ao container do infra-runner (ADR 0028 da raiz).
      workers: workerRemoverFrom(runner),
    }),
    concurrency: BUILD_RUNNER_CONCURRENCY,
    crontab: BUILD_RUNNER_CRONTAB,
  });
  // Falha definitiva de qualquer job vai ao Sentry; a do build já foi relatada pela task, com o
  // site e o estágio.
  reportJobFailures(worker.events, { ignore: (error) => error instanceof TransientBuildError });
  logger.info(
    {
      deployTarget: runner.DEPLOY_TARGET,
      image: runner.SITE_BUILDER_IMAGE,
      release:
        runner.RELEASE_DRIVER === 'local'
          ? 'local'
          : `github (${runner.GITHUB_RELEASE_REPOSITORY})`,
      infra: runner.INFRA_DRIVER,
    },
    'build-runner no ar',
  );
  await worker.promise;
  await pool.end();
});
