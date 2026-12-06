import { localDriver } from '../domain/infra/drivers.ts';
import {
  INFRA_APPLY_TASK,
  INFRA_CHECK_TASK,
  INFRA_PLAN_TASK,
  INFRA_REMOVE_WORKER_TASK,
} from '../domain/infra/schedule.ts';
import { parseCrontab } from 'graphile-worker';
import { describe, expect, it } from 'vitest';

import type { Db } from '../db/client.ts';
import { DAILY_GENERATION_TASK } from '../domain/briefs/daily-round.ts';
import type { BuildSettings } from '../domain/builds/plan.ts';
import type { ContainerRuntime } from '../domain/builds/runtime.ts';
import { CHECK_SITE_INFRA_TASK, CHECK_SITE_UP_TASK } from '../domain/builds/site-state.ts';
import { resolveModel } from '../domain/generation/generate.ts';
import { CORRECT_ARTICLE_TASK, GENERATE_ARTICLE_TASK } from '../domain/generation/runs.ts';
import { RESTORE_MEDIA_TASK } from '../domain/media/schedule.ts';
import type { ObjectStore } from '../domain/media/store.ts';
import { EMPTY_SITE_MEDIA_TASK } from '../domain/media/variants.ts';
import { RECONCILE_PREVIEW_TASK } from '../domain/preview/preview.ts';
import { CHECK_RELEASE_IMAGE_TASK, RELEASE_RUN_TASK } from '../domain/releases/releases.ts';
import { REQUEST_CORRECTION_TASK } from '../domain/reviews/correction-requests.ts';
import { LINK_CHECK_TASK } from '../domain/reviews/link-checks.ts';
import { REVIEW_OPINION_TASK } from '../domain/reviews/opinions.ts';
import type { WorkerRemover, ZoneChecker } from '../lib/cloudflare.ts';
import { DEPLOY_PROBE_TASK } from './tasks/deploy-probe.ts';
import { ERROR_TEST_BUILD_RUNNER_TASK, ERROR_TEST_WORKER_TASK } from './tasks/error-test.ts';
import { NOTIFY_NEW_ISSUES_TASK } from './tasks/notify-new-issues.ts';
import { WEEKLY_ISSUES_SUMMARY_TASK } from './tasks/weekly-issues-summary.ts';
import {
  BUILD_RUNNER_CRONTAB,
  buildRunnerTasks,
  workerCrontab,
  workerTasks,
} from './task-lists.ts';

const WORKER_CRONTAB = workerCrontab('0 9 * * *');

describe('backoffice-worker', () => {
  it('o cron roda a geração diária no horário da variável, numa tentativa e com fill de 6h', () => {
    const item = parseCrontab(workerCrontab('30 10 * * *')).find(
      (i) => i.task === DAILY_GENERATION_TASK,
    );

    expect(item).toBeDefined();
    expect(item?.options).toMatchObject({ maxAttempts: 1, backfillPeriod: 6 * 60 * 60 * 1000 });
    expect(workerCrontab('30 10 * * *').split('\n')).toContain(
      '30 10 * * * daily-generation ?max=1&fill=6h',
    );
    expect(WORKER_CRONTAB.split('\n')).toContain('0 9 * * * daily-generation ?max=1&fill=6h');
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });
    expect(tasks[DAILY_GENERATION_TASK]).toBeTypeOf('function');
  });

  it('o cron consolida a audiência a cada hora, na fila audience', () => {
    const item = parseCrontab(WORKER_CRONTAB).find((i) => i.task === 'aggregate-audience');

    expect(item).toBeDefined();
    expect(item?.options.queueName).toBe('audience');
    expect(item?.match).toBeTypeOf('function');
    expect(WORKER_CRONTAB.split('\n')).toContain('0 * * * * aggregate-audience ?queue=audience');
  });

  it('o cron confere a infra dos sites a cada 5 minutos, numa tentativa só', () => {
    const item = parseCrontab(WORKER_CRONTAB).find((i) => i.task === CHECK_SITE_INFRA_TASK);

    expect(item).toBeDefined();
    expect(item?.options.maxAttempts).toBe(1);
    expect(WORKER_CRONTAB.split('\n')).toContain('*/5 * * * * check-site-infra ?max=1');
  });

  it('o cron confere os sites publicados no ar a cada minuto, numa tentativa só', () => {
    const item = parseCrontab(WORKER_CRONTAB).find((i) => i.task === CHECK_SITE_UP_TASK);

    expect(item?.options.maxAttempts).toBe(1);
    expect(WORKER_CRONTAB.split('\n')).toContain('* * * * * check-site-up ?max=1');
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });
    expect(tasks[CHECK_SITE_UP_TASK]).toBeTypeOf('function');
  });

  it('o cron avisa erros novos no Slack a cada 5 minutos, mesmo sem variáveis', () => {
    const item = parseCrontab(WORKER_CRONTAB).find((i) => i.task === NOTIFY_NEW_ISSUES_TASK);

    expect(item?.options.maxAttempts).toBe(1);
    expect(WORKER_CRONTAB.split('\n')).toContain('*/5 * * * * notify-new-issues ?max=1');
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });
    expect(tasks[NOTIFY_NEW_ISSUES_TASK]).toBeTypeOf('function');
  });

  it('o cron manda o resumo semanal dos erros segunda às 9h de São Paulo, mesmo sem variáveis', () => {
    const item = parseCrontab(WORKER_CRONTAB).find((i) => i.task === WEEKLY_ISSUES_SUMMARY_TASK);

    expect(WORKER_CRONTAB.split('\n')).toContain('0 12 * * 1 weekly-issues-summary ?max=5&fill=6h');
    expect(item?.options.maxAttempts).toBe(5);
    expect(item?.options.backfillPeriod).toBe(6 * 60 * 60 * 1000);
    // Segunda 12h UTC = 9h em São Paulo; o Graphile avalia o cron em UTC.
    const at = (iso: string) => {
      const d = new Date(iso);
      return item?.match({
        min: d.getUTCMinutes(),
        hour: d.getUTCHours(),
        date: d.getUTCDate(),
        month: d.getUTCMonth() + 1,
        dow: d.getUTCDay(),
      });
    };
    expect(at('2026-12-07T12:00:00Z')).toBe(true);
    expect(at('2026-12-07T09:00:00Z')).toBe(false);
    expect(at('2026-12-08T12:00:00Z')).toBe(false);
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });
    expect(tasks[WEEKLY_ISSUES_SUMMARY_TASK]).toBeTypeOf('function');
  });

  it('registra a task aggregate-audience, sem montar o cliente do AE na partida', () => {
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
      aeClient: () => {
        throw new Error('montado na partida');
      },
    });

    expect(tasks['aggregate-audience']).toBeTypeOf('function');
    expect(Object.keys(tasks)).toContain('heartbeat');
    expect(tasks[CHECK_SITE_INFRA_TASK]).toBeTypeOf('function');
  });

  it('registra a checagem de links externos no worker, que tem saída para a internet', () => {
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });

    expect(LINK_CHECK_TASK).toBe('check-content-links');
    expect(tasks[LINK_CHECK_TASK]).toBeTypeOf('function');
  });

  it('registra a geração, a correção e o parecer automáticos no worker, com o modelo e a rota interna', () => {
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });

    expect(REVIEW_OPINION_TASK).toBe('review-opinion');
    expect(tasks[REVIEW_OPINION_TASK]).toBeTypeOf('function');
    expect(CORRECT_ARTICLE_TASK).toBe('correct-article');
    expect(tasks[GENERATE_ARTICLE_TASK]).toBeTypeOf('function');
    expect(tasks[CORRECT_ARTICLE_TASK]).toBeTypeOf('function');
    expect(REQUEST_CORRECTION_TASK).toBe('request-correction');
    expect(tasks[REQUEST_CORRECTION_TASK]).toBeTypeOf('function');
  });

  it('registra o esvaziamento da mídia do site no worker, o único com as credenciais S3', () => {
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });

    expect(EMPTY_SITE_MEDIA_TASK).toBe('empty-site-media');
    expect(tasks[EMPTY_SITE_MEDIA_TASK]).toBeTypeOf('function');
  });

  it('registra a regravação das variantes do site no worker, o único com as credenciais S3', () => {
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });

    expect(RESTORE_MEDIA_TASK).toBe('restore-site-media');
    expect(tasks[RESTORE_MEDIA_TASK]).toBeTypeOf('function');
  });

  it('registra a sonda do deploy no worker, o processo que ela prova', () => {
    const tasks = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });

    expect(tasks[DEPLOY_PROBE_TASK]).toBeTypeOf('function');
  });

  it('o erro de teste de cada processo fica só nele, para o job cair na parte certa', () => {
    const worker = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });
    const runner = buildRunnerTasks({
      db: {} as Db,
      runtime: {} as ContainerRuntime,
      settings: {} as BuildSettings,
      driver: { kind: 'local' },
      preview: { internalNetwork: 'orakel-internal', exportPreviewToken: 'p'.repeat(32) },
      infra: localDriver(),
      workers: {} as WorkerRemover,
    });

    expect(Object.keys(worker)).toContain(ERROR_TEST_WORKER_TASK);
    expect(Object.keys(worker)).not.toContain(ERROR_TEST_BUILD_RUNNER_TASK);
    expect(Object.keys(runner)).toContain(ERROR_TEST_BUILD_RUNNER_TASK);
    expect(Object.keys(runner)).not.toContain(ERROR_TEST_WORKER_TASK);
  });
});

describe('build-runner', () => {
  it('só o build-runner registra a conferência da imagem, a troca da prévia, o run das releases, a infra do site e a remoção do Worker (Docker, GitHub, segredos de infra e token de deploy)', () => {
    const runner = buildRunnerTasks({
      db: {} as Db,
      runtime: {} as ContainerRuntime,
      settings: {} as BuildSettings,
      driver: { kind: 'local' },
      preview: { internalNetwork: 'orakel-internal', exportPreviewToken: 'p'.repeat(32) },
      infra: localDriver(),
      workers: {} as WorkerRemover,
    });
    const worker = workerTasks({
      db: {} as Db,
      store: {} as ObjectStore,
      generation: { model: resolveModel('fixture'), pricing: {} },
      api: { url: 'http://backoffice-web:3000', token: 'g'.repeat(32) },
      zones: {} as ZoneChecker,
      briefDispatch: { produce: null, pipelineId: 'example' },
    });

    expect(Object.keys(runner).sort()).toEqual(
      [
        'build',
        CHECK_RELEASE_IMAGE_TASK,
        RECONCILE_PREVIEW_TASK,
        RELEASE_RUN_TASK,
        'rollback',
        INFRA_PLAN_TASK,
        INFRA_APPLY_TASK,
        INFRA_CHECK_TASK,
        INFRA_REMOVE_WORKER_TASK,
        ERROR_TEST_BUILD_RUNNER_TASK,
      ].sort(),
    );
    expect(Object.keys(worker)).not.toContain(INFRA_CHECK_TASK);
    expect(Object.keys(worker)).not.toContain(INFRA_PLAN_TASK);
    expect(Object.keys(worker)).not.toContain(INFRA_APPLY_TASK);
    expect(Object.keys(worker)).not.toContain(INFRA_REMOVE_WORKER_TASK);
    expect(Object.keys(worker)).not.toContain(CHECK_RELEASE_IMAGE_TASK);
    expect(Object.keys(worker)).not.toContain(RELEASE_RUN_TASK);
    expect(Object.keys(worker)).not.toContain(RECONCILE_PREVIEW_TASK);
    expect(Object.keys(runner)).not.toContain(LINK_CHECK_TASK);
    expect(Object.keys(runner)).not.toContain(EMPTY_SITE_MEDIA_TASK);
    expect(Object.keys(runner)).not.toContain(RESTORE_MEDIA_TASK);
    expect(Object.keys(runner)).not.toContain(DEPLOY_PROBE_TASK);
  });

  it('o build-runner não tem cron: a conferência da infra não roda sozinha', () => {
    expect(parseCrontab(BUILD_RUNNER_CRONTAB)).toEqual([]);
  });
});
