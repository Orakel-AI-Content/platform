import type { TaskList } from 'graphile-worker';
import type { Logger } from 'pino';

import type { DeliverContent } from '../backoffice/contents.ts';
import type { StoreImage } from '../backoffice/media-uploads.ts';
import type { ReadPublished } from '../backoffice/published.ts';
import type { DeliverVersion } from '../backoffice/versions.ts';
import type { Db } from '../db/client.ts';
import type { ExecutionLog } from '../executions.ts';
import type { ImageModelSource } from '../llm/image.ts';
import type { ModelSet } from '../llm/model.ts';
import type { NotifyStop } from '../productions/notify-stop.ts';
import { createErrorTestTask, ERROR_TEST_TASK } from './tasks/error-test.ts';
import { createHeartbeatTask, HEARTBEAT_TASK } from './tasks/heartbeat.ts';
import { createProbeTask, PROBE_TASK } from './tasks/probe.ts';
import { createRunStageTask, RUN_STAGE_TASK } from './tasks/run-stage.ts';
import { createSweepStalledTask, SWEEP_STALLED_TASK } from './tasks/sweep-stalled.ts';

export interface GeneratorTaskDeps {
  logger: Logger;
  db: Db;
  models: ModelSet;
  /** O modelo de imagem em vigor, lido a cada imagem (llm/image.ts, `settingsImageModel`). */
  imageModels: ImageModelSource;
  log: ExecutionLog;
  /** Prazo sem progresso da varredura (PRODUCTION_STALL_MINUTES). */
  stallMinutes: number;
  /** Tentativas de cada etapa de produção (PRODUCTION_STAGE_MAX_ATTEMPTS). */
  maxAttempts: number;
  readPublished: ReadPublished;
  deliverContent: DeliverContent;
  deliverVersion: DeliverVersion;
  storeImage: StoreImage;
  /** Teto de custo por artigo, em dólares (PRODUCTION_COST_CEILING_USD). */
  costCeilingUsd: number;
  /** Máximo de imagens no corpo do artigo (ARTICLE_BODY_IMAGES_MAX). */
  bodyImagesMax: number;
  /** Teto de produções `running` (GENERATOR_MAX_RUNNING_PRODUCTIONS), para a admissão. */
  maxRunning: number;
  /** Aviso no Slack da produção que parou (noStopNotice sem SLACK_WEBHOOK_URL). */
  notifyStop: NotifyStop;
  /** HEARTBEAT_BASE_URL; sem ela, o sinal de vida não sai. */
  heartbeatBaseUrl: string | undefined;
}

/**
 * Tasks que o runner do motor executa: a sonda, as etapas das produções, a varredura das
 * produções sem progresso e o sinal de vida (essas duas no cron, `GENERATOR_CRONTAB`) e o erro
 * de teste (`bin/error-test.ts`).
 */
export function generatorTasks(deps: GeneratorTaskDeps): TaskList {
  return {
    [PROBE_TASK]: createProbeTask(deps.logger),
    [RUN_STAGE_TASK]: createRunStageTask(deps),
    [SWEEP_STALLED_TASK]: createSweepStalledTask(deps),
    [HEARTBEAT_TASK]: createHeartbeatTask(deps),
    [ERROR_TEST_TASK]: createErrorTestTask(),
  };
}

/**
 * Cron embutido do runner do motor, a cada 5 minutos e numa tentativa só (a próxima é o próprio
 * cron): a varredura das produções sem progresso (platform#1068) e o sinal de vida `generator`
 * (platform#1092). O sinal sai pela fila: com ela parada, ele para, e o Healthchecks.io avisa.
 */
export const GENERATOR_CRONTAB = [
  `*/5 * * * * ${SWEEP_STALLED_TASK} ?max=1`,
  `*/5 * * * * ${HEARTBEAT_TASK} ?max=1`,
].join('\n');
