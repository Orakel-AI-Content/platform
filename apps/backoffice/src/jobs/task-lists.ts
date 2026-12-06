import type { TaskList } from 'graphile-worker';

import { AGGREGATE_AUDIENCE_TASK, AUDIENCE_QUEUE } from '../domain/audience/schedule.ts';
import { DAILY_GENERATION_TASK } from '../domain/briefs/daily-round.ts';
import { CORRECT_ARTICLE_TASK, GENERATE_ARTICLE_TASK } from '../domain/generation/runs.ts';
import { REPROCESS_TASK } from '../domain/media/reprocess.ts';
import { RESTORE_MEDIA_TASK } from '../domain/media/schedule.ts';
import { INGEST_TASK } from '../domain/media/upload.ts';
import { EMPTY_SITE_MEDIA_TASK, VARIANTS_TASK } from '../domain/media/variants.ts';
import { ROLLBACK_TASK } from '../domain/builds/schedule.ts';
import { CHECK_SITE_INFRA_TASK, CHECK_SITE_UP_TASK } from '../domain/builds/site-state.ts';
import { PUBLISH_SCHEDULED_TASK } from '../domain/publications/schedule.ts';
import { RECONCILE_PREVIEW_TASK } from '../domain/preview/preview.ts';
import { REQUEST_CORRECTION_TASK } from '../domain/reviews/correction-requests.ts';
import { LINK_CHECK_TASK } from '../domain/reviews/link-checks.ts';
import { REVIEW_OPINION_TASK } from '../domain/reviews/opinions.ts';
import { CHECK_RELEASE_IMAGE_TASK, RELEASE_RUN_TASK } from '../domain/releases/releases.ts';
import {
  INFRA_APPLY_TASK,
  INFRA_CHECK_TASK,
  INFRA_PLAN_TASK,
  INFRA_REMOVE_WORKER_TASK,
} from '../domain/infra/schedule.ts';
import {
  createAggregateAudienceTask,
  type AggregateAudienceTaskDeps,
} from './tasks/aggregate-audience.ts';
import { createBuildTask, type BuildTaskDeps } from './tasks/build.ts';
import { createCheckContentLinksTask } from './tasks/check-content-links.ts';
import { createCheckReleaseImageTask } from './tasks/check-release-image.ts';
import { createCheckSiteInfraTask, type CheckSiteInfraTaskDeps } from './tasks/check-site-infra.ts';
import { createCheckSiteUpTask } from './tasks/check-site-up.ts';
import { createCorrectArticleTask } from './tasks/correct-article.ts';
import {
  createDailyGenerationTask,
  type DailyGenerationTaskDeps,
} from './tasks/daily-generation.ts';
import { DEPLOY_PROBE_TASK, deployProbe } from './tasks/deploy-probe.ts';
import {
  createErrorTestTask,
  ERROR_TEST_BUILD_RUNNER_TASK,
  ERROR_TEST_WORKER_TASK,
} from './tasks/error-test.ts';
import {
  createGenerateArticleTask,
  type GenerateArticleTaskDeps,
} from './tasks/generate-article.ts';
import { createEmptySiteMediaTask } from './tasks/empty-site-media.ts';
import { heartbeat } from './tasks/heartbeat.ts';
import { createInfraApplyTask } from './tasks/infra-apply.ts';
import { createInfraCheckTask } from './tasks/infra-check.ts';
import { createInfraPlanTask } from './tasks/infra-plan.ts';
import {
  createInfraRemoveWorkerTask,
  type InfraRemoveWorkerTaskDeps,
} from './tasks/infra-remove-worker.ts';
import type { InfraTaskDeps } from './tasks/infra-run.ts';
import { createIngestMediaTask } from './tasks/ingest-media.ts';
import { createMediaReprocessTask } from './tasks/media-reprocess.ts';
import { createMediaVariantsTask, type MediaVariantsTaskDeps } from './tasks/media-variants.ts';
import {
  createNotifyNewIssuesTask,
  NOTIFY_NEW_ISSUES_TASK,
  type NotifyNewIssuesTaskDeps,
} from './tasks/notify-new-issues.ts';
import { createPublishScheduledTask } from './tasks/publish-scheduled.ts';
import {
  createReconcilePreviewTask,
  type ReconcilePreviewTaskDeps,
} from './tasks/reconcile-preview.ts';
import { createRestoreSiteMediaTask } from './tasks/restore-site-media.ts';
import { createReleaseRunTask, type ReleaseRunTaskDeps } from './tasks/release-run.ts';
import { createRequestCorrectionTask } from './tasks/request-correction.ts';
import { createReviewOpinionTask } from './tasks/review-opinion.ts';
import { createRollbackTask } from './tasks/rollback.ts';
import {
  createWeeklyIssuesSummaryTask,
  WEEKLY_ISSUES_SUMMARY_TASK,
} from './tasks/weekly-issues-summary.ts';

export type WorkerTaskDeps = MediaVariantsTaskDeps &
  Pick<GenerateArticleTaskDeps, 'generation' | 'api'> &
  Pick<CheckSiteInfraTaskDeps, 'zones'> &
  Pick<NotifyNewIssuesTaskDeps, 'alerts'> &
  Pick<DailyGenerationTaskDeps, 'briefDispatch'> &
  Partial<Omit<AggregateAudienceTaskDeps, 'db'>>;

/**
 * Jobs gerais do backoffice-worker. O agregador entra aqui, com o cron dele (ADR 0009 da raiz),
 * a sonda do deploy, que prova que este processo pega jobs da fila (workspace#132), e o erro de
 * teste do comando de diagnóstico (workspace#154).
 */
export function workerTasks(deps: WorkerTaskDeps): TaskList {
  return {
    heartbeat,
    [DEPLOY_PROBE_TASK]: deployProbe,
    [ERROR_TEST_WORKER_TASK]: createErrorTestTask('worker'),
    [INGEST_TASK]: createIngestMediaTask(deps),
    [VARIANTS_TASK]: createMediaVariantsTask(deps),
    [REPROCESS_TASK]: createMediaReprocessTask(deps),
    [EMPTY_SITE_MEDIA_TASK]: createEmptySiteMediaTask(deps),
    [RESTORE_MEDIA_TASK]: createRestoreSiteMediaTask(deps),
    [PUBLISH_SCHEDULED_TASK]: createPublishScheduledTask(deps),
    [GENERATE_ARTICLE_TASK]: createGenerateArticleTask(deps),
    [CORRECT_ARTICLE_TASK]: createCorrectArticleTask(deps),
    [REQUEST_CORRECTION_TASK]: createRequestCorrectionTask(deps),
    [AGGREGATE_AUDIENCE_TASK]: createAggregateAudienceTask(deps),
    [CHECK_SITE_INFRA_TASK]: createCheckSiteInfraTask(deps),
    [CHECK_SITE_UP_TASK]: createCheckSiteUpTask(deps),
    [LINK_CHECK_TASK]: createCheckContentLinksTask(deps),
    [REVIEW_OPINION_TASK]: createReviewOpinionTask(deps),
    [NOTIFY_NEW_ISSUES_TASK]: createNotifyNewIssuesTask(deps),
    [WEEKLY_ISSUES_SUMMARY_TASK]: createWeeklyIssuesSummaryTask(deps),
    [DAILY_GENERATION_TASK]: createDailyGenerationTask(deps),
  };
}

/**
 * Cron embutido do Graphile Worker (formato crontab + nome da task). A consolidação da
 * audiência roda de hora em hora na fila `audience`, a mesma do comando da operação. A
 * conferência da infra roda a cada 5 minutos, numa tentativa só: a próxima é o próprio cron. O
 * aviso de erros no Slack também (platform#993): sem as variáveis, a task sai sem fazer nada. A
 * conferência de que os sites publicados estão no ar (workspace#156) roda a cada minuto, numa
 * tentativa só, e sem HEARTBEAT_BASE_URL sai sem pedir página nenhuma. O resumo semanal dos
 * abertos (platform#994) sai segunda às 12h UTC, 9h em São Paulo (sem horário de verão; o cron do
 * Graphile é em UTC), com até 5 tentativas e `fill` de 6h para o worker parado na hora. A
 * rodada diária da geração (workspace#170) sai no horário de GENERATION_ROUND_CRON, numa tentativa
 * só (repetir não adianta: a rodada do dia já ficou gravada em cada site) e com `fill` de 6h; a
 * reposição usa o dia do horário perdido, e a rodada já feita naquele dia é pulada.
 */
export function workerCrontab(roundCron: string): string {
  return [
    '*/5 * * * * heartbeat',
    `0 * * * * ${AGGREGATE_AUDIENCE_TASK} ?queue=${AUDIENCE_QUEUE}`,
    `*/5 * * * * ${CHECK_SITE_INFRA_TASK} ?max=1`,
    `* * * * * ${CHECK_SITE_UP_TASK} ?max=1`,
    `*/5 * * * * ${NOTIFY_NEW_ISSUES_TASK} ?max=1`,
    `0 12 * * 1 ${WEEKLY_ISSUES_SUMMARY_TASK} ?max=5&fill=6h`,
    `${roundCron} ${DAILY_GENERATION_TASK} ?max=1&fill=6h`,
  ].join('\n');
}

/**
 * O build-runner executa builds e rollbacks (fila `build:<site>`), a conferência da imagem
 * das releases e a troca do container da prévia (fila `preview`, ADR 0024 da raiz), os únicos
 * jobs que falam com o Docker, e o run do release.yml, o único que usa a credencial do GitHub
 * (ADR 0022 da raiz), e o plano, o apply e a conferência da infra do site (fila `infra:<site>`,
 * ADR 0027 da raiz), os únicos que recebem os segredos de infra, e a remoção do Worker do site, o
 * primeiro elo da remoção da infra, com o token de deploy (ADR 0028 da raiz), e o erro de teste do
 * comando de diagnóstico (workspace#154); concorrência 2.
 */
export function buildRunnerTasks(
  deps: BuildTaskDeps &
    Pick<ReleaseRunTaskDeps, 'driver'> &
    Pick<ReconcilePreviewTaskDeps, 'preview'> &
    Pick<InfraTaskDeps, 'infra'> &
    Pick<InfraRemoveWorkerTaskDeps, 'workers'>,
): TaskList {
  return {
    build: createBuildTask(deps),
    [ROLLBACK_TASK]: createRollbackTask(deps),
    [CHECK_RELEASE_IMAGE_TASK]: createCheckReleaseImageTask(deps),
    [RELEASE_RUN_TASK]: createReleaseRunTask(deps),
    [RECONCILE_PREVIEW_TASK]: createReconcilePreviewTask(deps),
    [INFRA_PLAN_TASK]: createInfraPlanTask(deps),
    [INFRA_APPLY_TASK]: createInfraApplyTask(deps),
    [INFRA_CHECK_TASK]: createInfraCheckTask(deps),
    [INFRA_REMOVE_WORKER_TASK]: createInfraRemoveWorkerTask(deps),
    [ERROR_TEST_BUILD_RUNNER_TASK]: createErrorTestTask('build-runner'),
  };
}
export const BUILD_RUNNER_CONCURRENCY = 2;

/**
 * Cron do build-runner: vazio. A conferência da infra contra a descrição (workspace#98) não roda
 * sozinha, nem por cron nem na partida (workspace#102); o próximo cron do build-runner entra aqui.
 */
export const BUILD_RUNNER_CRONTAB = '';
