// Entrypoint do motor: node src/bin/serve.ts. Única borda com process: valida o ambiente,
// sobe o servidor e a fila e encerra limpo no SIGTERM/SIGINT (o docker stop manda SIGTERM).
//
// Ambiente inválido (inclusive LLM_API_KEY ausente fora de fixture, ou DATABASE_URL ausente):
// sai com 1 e uma linha no log que cita a variável, nunca o valor. O pool do banco abre aqui e
// só conecta na primeira consulta (o boot não espera o Postgres); serve as consultas, o registro
// de execuções e a fila, e as migrações rodam antes, no generator-migrate. Os modelos do LLM da
// instalação (LLM_MODEL e LLM_RECIPE_MODELS) e o de imagem (IMAGE_MODEL) são resolvidos aqui, uma
// vez: modelo inválido derruba a subida. O modelo de cada geração, porém, é o da configuração do
// provedor de IA em vigor, lida a cada chamada paga (llm/model.ts, `settingsModels`), com os da
// instalação valendo enquanto ninguém salvou; o HTTP e a fila leem do mesmo armazenamento. A
// imagem segue a mesma regra (llm/image.ts, `settingsImageModel`; platform#1275): a escolha de
// imagem salva vale a cada imagem, e o IMAGE_MODEL enquanto ninguém a salvou. As
// chaves dos provedores de texto (LLM_API_KEY, da Anthropic, OPENAI_API_KEY e OPENROUTER_API_KEY)
// ficam presas na função que cria o modelo salvo e não saem daqui; a subida só exige a do
// provedor de cada modelo da instalação, e o provedor em vigor sem chave falha a geração, com a
// execução registrada (platform#1256).
// Fila (src/jobs/runner.ts): o runner do Graphile sobe depois do HTTP, no mesmo pool, e tenta de
// novo em segundo plano enquanto o Postgres estiver fora. As etapas das produções rodam nele, com
// os mesmos modelos e o mesmo registro de execuções do HTTP, e leem o publicado no Backoffice
// (BACKOFFICE_URL, com o GENERATOR_TOKEN); a imagem gerada é gravada no armazenamento de mídia
// (S3_*, só o prefixo de envios) e registrada no Backoffice pela rota interna de envios. A cada vez que a fila conecta, as produções em espera
// são admitidas até o GENERATOR_MAX_RUNNING_PRODUCTIONS (platform#1070); a etapa que esgota as
// tentativas (PRODUCTION_STAGE_MAX_ATTEMPTS) para a produção pelo `job:failed` de cada runner, e
// a vaga liberada admite a próxima.
// Recuperação (src/productions/recover.ts): antes de a fila pegar o primeiro job, as execuções
// abertas antes desta partida fecham como interrompidas e as travas do processo anterior soltam;
// é tentada de novo com a fila enquanto o Postgres estiver fora. O cron da fila para as produções
// sem progresso além de PRODUCTION_STALL_MINUTES e admite as em espera na vaga liberada.
// Sentry (platform#1091): ligado logo depois do ambiente, com o DSN do projeto do motor (SENTRY_DSN,
// vazio desliga) e o filtro do motor (src/sentry.ts), que tira a mensagem livre dos erros. Vão o
// erro inesperado do HTTP (server.ts) e a falha definitiva de job (`reportJobFailures`, no
// `job:failed` de cada runner); a tentativa que ainda será repetida não vai.
// Aviso de parada (src/productions/notify-stop.ts): toda produção parada é avisada no Slack pelo
// SLACK_WEBHOOK_URL; sem ele, o motor sobe e não avisa.
// Encerramento: o runner para de pegar jobs e espera os em curso; server.close() para de aceitar
// conexões e espera as respostas em andamento; depois o pool fecha.
import type { Server } from 'node:http';
import { initSentry, reportJobFailures } from '@orakel/monitoring/sentry';
import { slackWebhook } from '@orakel/monitoring/slack';
import pino, { type Logger } from 'pino';
import { createContentDeliverer } from '../backoffice/contents.ts';
import { createImageStore, createImageUploader } from '../backoffice/media-uploads.ts';
import { createPublishedReader } from '../backoffice/published.ts';
import { createVersionDeliverer } from '../backoffice/versions.ts';
import { createDb, createPool } from '../db/client.ts';
import { EnvError, parseEnv } from '../env.ts';
import { createExecutionLog } from '../executions.ts';
import { startQueueRunner } from '../jobs/runner.ts';
import { GENERATOR_CRONTAB, generatorTasks } from '../jobs/task-list.ts';
import { resolveImageModel, settingsImageModel } from '../llm/image.ts';
import { imageProviderAvailability, providerAvailability } from '../llm/catalog.ts';
import { resolveModel, resolveModels, settingsModels, type ProviderKeys } from '../llm/model.ts';
import { admitQueued } from '../productions/admission.ts';
import { createStopNotifier, noStopNotice } from '../productions/notify-stop.ts';
import { recoverInterruptedProductions } from '../productions/recover.ts';
import { stopProductionsOnExhaustion } from '../productions/stop.ts';
import { generatorEventFilter } from '../sentry.ts';
import { createGeneratorServer } from '../server.ts';
import { createSettingsStore } from '../settings.ts';
import { createS3Client, s3UploadStore } from '../storage/s3.ts';

interface SignalSource {
  once(signal: NodeJS.Signals, listener: () => void): unknown;
}

export function createLogger(): Logger {
  return pino({
    name: 'generator',
    level: process.env.LOG_LEVEL ?? 'info',
    base: { service: 'generator' },
    redact: ['authorization', '*.authorization', 'token', '*.token', 'apiKey', '*.apiKey'],
  });
}

interface CloseOptions {
  signals?: SignalSource;
  /** Roda antes de fechar o servidor: parar a fila. */
  beforeClose?: () => Promise<void>;
}

/**
 * Resolve quando o primeiro SIGTERM/SIGINT chega, o `beforeClose` termina e o servidor termina as
 * respostas em curso.
 */
export function closeOnSignal(
  server: Server,
  logger: Logger,
  { signals = process, beforeClose }: CloseOptions = {},
) {
  return new Promise<void>((resolve, reject) => {
    let closing = false;
    const close = (signal: NodeJS.Signals) => {
      if (closing) return;
      closing = true;
      logger.info({ signal }, 'encerrando o motor');
      void (beforeClose?.() ?? Promise.resolve()).then(
        () => server.close((error) => (error === undefined ? resolve() : reject(error))),
        reject,
      );
    };
    signals.once('SIGTERM', () => close('SIGTERM'));
    signals.once('SIGINT', () => close('SIGINT'));
  });
}

export async function serve(
  env: NodeJS.ProcessEnv = process.env,
  logger: Logger = createLogger(),
): Promise<number> {
  // Toda execução aberta antes deste instante é do processo anterior.
  const bootAt = new Date();
  let parsed;
  try {
    parsed = parseEnv(env);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    logger.fatal(error.message);
    return 1;
  }
  const sentry = initSentry('generator', parsed.SENTRY_DSN, { filter: generatorEventFilter });
  // Uma chave por provedor de texto; a resolução do modelo escolhe a do provedor dele.
  const providerKeys: ProviderKeys = {
    anthropic: parsed.LLM_API_KEY,
    openai: parsed.OPENAI_API_KEY,
    openrouter: parsed.OPENROUTER_API_KEY,
  };
  const installation = resolveModels(parsed.LLM_MODEL, parsed.LLM_RECIPE_MODELS, providerKeys);
  // A imagem pelo OpenRouter usa a chave dos textos; a do Google tem a dela (ADR 0037 e 0042).
  const imageKeys = { google: parsed.IMAGE_API_KEY, openrouter: parsed.OPENROUTER_API_KEY };
  const installationImage = resolveImageModel(parsed.IMAGE_MODEL, imageKeys);
  const pool = createPool(parsed.DATABASE_URL, logger);
  const db = createDb(pool);
  // Um armazenamento só: o que a rota de configuração grava é o que a próxima geração lê.
  const settingsStore = createSettingsStore(db);
  const models = settingsModels(settingsStore, installation, (id) =>
    resolveModel(id, providerKeys),
  );
  // As chaves de imagem ficam presas aqui, como as de texto: o modelo salvo é resolvido com elas.
  const imageModels = settingsImageModel(settingsStore, installationImage, (id) =>
    resolveImageModel(id, imageKeys),
  );
  const readPublished = createPublishedReader({
    baseUrl: parsed.BACKOFFICE_URL,
    token: parsed.GENERATOR_TOKEN,
  });
  // O motor só grava envios novos em media-originals/uploads/ (ADR 0036); registrar e ingerir é
  // do Backoffice, pela rota interna de envios.
  const uploadStore = s3UploadStore(createS3Client(parsed));
  const mediaUploads = { baseUrl: parsed.BACKOFFICE_URL, token: parsed.GENERATOR_TOKEN };
  const server = createGeneratorServer(parsed, models, db, logger, {
    readPublished,
    imageModels,
    // A rota de outra imagem grava e registra o envio, sem esperar a ingestão.
    uploadImage: createImageUploader(uploadStore, mediaUploads),
    // A configuração do provedor recebe só se há chave, nunca a chave.
    settings: {
      installation: {
        defaultModel: parsed.LLM_MODEL,
        recipeModels: parsed.LLM_RECIPE_MODELS,
        imageModel: parsed.IMAGE_MODEL,
      },
      availability: providerAvailability(providerKeys),
      // As mesmas chaves do `imageModels` acima: a dos textos no OpenRouter, a IMAGE_API_KEY no Google.
      imageAvailability: imageProviderAvailability({
        openrouter: parsed.OPENROUTER_API_KEY,
        google: parsed.IMAGE_API_KEY,
      }),
      store: settingsStore,
      // O teste de uma escolha recebe o modelo já resolvido, com a chave dentro.
      resolveModel: (modelId) => resolveModel(modelId, providerKeys),
    },
  });
  // Sinal antes de a fila subir: não há o que parar.
  let stopQueue = (): Promise<void> => Promise.resolve();
  const closed = closeOnSignal(server, logger, { beforeClose: () => stopQueue() });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(parsed.GENERATOR_PORT, resolve);
  });
  logger.info(
    {
      port: parsed.GENERATOR_PORT,
      version: parsed.GENERATOR_VERSION,
      model: models.default.id,
      recipeModels: parsed.LLM_RECIPE_MODELS,
      imageModel: imageModels.installation.id,
      maxRunningProductions: parsed.GENERATOR_MAX_RUNNING_PRODUCTIONS,
      sentry,
      stopNotice: parsed.SLACK_WEBHOOK_URL !== undefined,
    },
    'motor no ar',
  );
  const admission = {
    maxRunning: parsed.GENERATOR_MAX_RUNNING_PRODUCTIONS,
    maxAttempts: parsed.PRODUCTION_STAGE_MAX_ATTEMPTS,
  };
  const notifyStop =
    parsed.SLACK_WEBHOOK_URL === undefined
      ? noStopNotice
      : createStopNotifier(slackWebhook({ webhookUrl: parsed.SLACK_WEBHOOK_URL }), logger);
  const taskList = generatorTasks({
    logger,
    db,
    models,
    imageModels,
    log: createExecutionLog(db),
    stallMinutes: parsed.PRODUCTION_STALL_MINUTES,
    ...admission,
    readPublished,
    deliverContent: createContentDeliverer({
      baseUrl: parsed.BACKOFFICE_URL,
      token: parsed.GENERATOR_TOKEN,
    }),
    deliverVersion: createVersionDeliverer({
      baseUrl: parsed.BACKOFFICE_URL,
      token: parsed.GENERATOR_TOKEN,
    }),
    storeImage: createImageStore(uploadStore, mediaUploads),
    costCeilingUsd: parsed.PRODUCTION_COST_CEILING_USD,
    bodyImagesMax: parsed.ARTICLE_BODY_IMAGES_MAX,
    notifyStop,
    heartbeatBaseUrl: parsed.HEARTBEAT_BASE_URL,
  });
  const admit = async () => {
    const admitted = await db.transaction((tx) => admitQueued(tx, admission));
    if (admitted.length > 0) logger.info({ admitted }, 'produções em espera admitidas na partida');
  };
  const queue = startQueueRunner({
    pool,
    taskList,
    logger,
    crontab: GENERATOR_CRONTAB,
    beforeFirstRun: async () => {
      const recovered = await recoverInterruptedProductions(db, bootAt);
      if (recovered.executions.length > 0 || recovered.workers.length > 0) {
        logger.warn(recovered, 'execuções interrompidas fechadas e travas da fila soltas');
      }
    },
    onStart: admit,
    onEvents: (events) => {
      reportJobFailures(events);
      stopProductionsOnExhaustion(events, { db, logger, admit: admission, notifyStop });
    },
  });
  stopQueue = () => queue.stop();
  await closed;
  await pool.end();
  logger.info('motor encerrado');
  return 0;
}

if (import.meta.main) process.exitCode = await serve();
