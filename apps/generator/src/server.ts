// Servidor HTTP do motor (ADR 0034), em node:http sem framework. Recebe o ambiente já
// validado e não lê process.env: os testes sobem um servidor real em porta efêmera.
//
//   GET /health          público, devolve HealthSchema (o Backoffice e o compose conferem)
//   o resto              exige Authorization: Bearer <GENERATOR_SERVICE_TOKEN>; sem ele, 401
//   POST /v1/test-call   chamada de teste ao LLM (routes/test-call.ts), com o modelo padrão ou
//                        com a escolha de provedor e modelo que veio no pedido
//   POST /v1/run-recipe  executar receita, geração e ajuste (routes/run-recipe.ts), com a
//                        execução registrada (executions.ts)
//   GET /v1/runs/:id, /v1/sites/:siteId/contents/:contentId/runs, /v1/sites/:siteId/cost,
//       /v1/sites/:siteId/generations, /v1/sites/:siteId/contents/:contentId/research
//                        consultas de execuções, de custo, de gerações e das fontes e
//                        sugestões de um conteúdo (routes/runs.ts)
//   POST /v1/regenerate-image
//                        outra imagem por comentário (routes/regenerate-image.ts): planeja,
//                        gera, grava e registra o envio, com as execuções registradas
//   POST /v1/productions, GET /v1/productions/:id
//                        produzir artigo e consultar o andamento (routes/productions.ts)
//   GET /v1/settings, PUT /v1/settings
//                        ler e salvar a configuração do provedor de IA (routes/settings.ts)
//
// O banco chega como Db já criado (bin/serve.ts abre o pool); nada aqui conecta sozinho. O
// registro de execuções usa esse mesmo Db, e os testes podem trocá-lo por um em memória.
// Os modelos do LLM chegam do boot como um ModelSet (llm/model.ts): a chamada de teste usa o
// padrão da instalação; "executar receita" e outra imagem perguntam o modelo da receita a cada
// chamada, e a resposta vem da configuração do provedor de IA em vigor. Os testes injetam o fixture.
// O leitor do publicado (backoffice/published.ts) também chega do boot, para a receita que declara
// os títulos publicados; os testes o trocam por um falso.
// O modelo de imagem em vigor (llm/image.ts, lido a cada pedido) e a gravação do envio
// (backoffice/media-uploads.ts) também chegam do boot, para a rota de outra imagem; sem eles, ela
// responde internal.
// A configuração do provedor (routes/settings.ts) recebe do boot o que vale na instalação e a
// disponibilidade de cada provedor, já como booleano: a chave do provedor não chega ao servidor.
// A chamada de teste com escolha usa essa mesma disponibilidade e um resolvedor de modelo que o
// boot entrega já com a chave dentro; sem ele, o pedido com escolha responde internal.
// Toda resposta segue o @orakel/generator-contract, inclusive as de erro.
// Erro inesperado (o 500 internal) vai ao Sentry pelo `report` (platform#1091), com o método e a
// rota sem query; as respostas de erro previstas (400, 401, 404, 422, 503) não vão.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  CONTRACT_VERSION,
  HealthSchema,
  type ErrorCode,
  type ErrorResponse,
  type MissingSectionsError,
  type TestCallFailure,
} from '@orakel/generator-contract';
import { reportToSentry, type ReportFailure } from '@orakel/monitoring/sentry';
import type { Logger } from 'pino';
import type { Db } from './db/client.ts';
import type { Env } from './env.ts';
import type { UploadImage } from './backoffice/media-uploads.ts';
import type { ReadPublished } from './backoffice/published.ts';
import { createExecutionLog, type ExecutionLog } from './executions.ts';
import type { ImageModelSource } from './llm/image.ts';
import type { ModelSet, ResolvedModel } from './llm/model.ts';
import { REGENERATE_IMAGE_PATH, regenerateImage } from './routes/regenerate-image.ts';
import {
  RUN_MAX_BODY_BYTES,
  RUN_RECIPE_PATH,
  runRecipe,
  type RunRecipeFailure,
} from './routes/run-recipe.ts';
import {
  getProductionProgress,
  matchProductionRoute,
  PRODUCE_MAX_BODY_BYTES,
  produceArticle,
} from './routes/productions.ts';
import { matchQueryRoute, runQuery } from './routes/runs.ts';
import {
  readSettings,
  saveSettings,
  SETTINGS_PATH,
  type InstallationSettings,
  type SettingsContext,
} from './routes/settings.ts';
import {
  isChoiceFailure,
  TEST_CALL_PATH,
  testCall,
  type TestCallChoiceContext,
  type TestCallChoiceFailure,
} from './routes/test-call.ts';
import {
  imageProviderAvailability,
  type ImageProviderAvailability,
  type ProviderAvailability,
} from './llm/catalog.ts';
import { createSettingsStore, type SettingsStore } from './settings.ts';

export type ServerEnv = Pick<
  Env,
  | 'GENERATOR_VERSION'
  | 'GENERATOR_SERVICE_TOKEN'
  | 'GENERATOR_MAX_RUNNING_PRODUCTIONS'
  | 'PRODUCTION_STAGE_MAX_ATTEMPTS'
>;

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  not_found: 404,
  provider_unavailable: 503,
  internal: 500,
};

/**
 * Compara o Bearer em tempo constante: os dois lados viram sha256 antes do timingSafeEqual,
 * para o tempo não depender do tamanho nem do primeiro caractere diferente. Mesmo algoritmo
 * do hasBearer do Backoffice (um app não importa o outro).
 */
export function hasBearer(header: string | undefined, expected: string): boolean {
  const match = /^Bearer (.+)$/.exec(header ?? '');
  if (match?.[1] === undefined) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(match[1]), digest(expected));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function sendError(res: ServerResponse, code: ErrorCode, message: string): void {
  const body: ErrorResponse = { error: { code, message } };
  if (code === 'unauthorized') res.setHeader('www-authenticate', 'Bearer');
  sendJson(res, STATUS[code], body);
}

/**
 * Seção exigida ausente: 422, para não se confundir com o bad_request. O Backoffice decide
 * pelo corpo (MissingSectionsErrorSchema), não pelo status.
 */
export const MISSING_SECTIONS_STATUS = 422;

function sendRunRecipeError(res: ServerResponse, failure: RunRecipeFailure): void {
  if (failure.code !== 'missing_profile_sections') {
    sendError(res, failure.code, failure.message);
    return;
  }
  const body: MissingSectionsError = {
    error: {
      code: failure.code,
      message: failure.message,
      missingSections: failure.missingSections,
    },
  };
  sendJson(res, MISSING_SECTIONS_STATUS, body);
}

/**
 * Falha da escolha testada: 503 como o provider_unavailable, com o corpo do TestCallFailureSchema.
 * O Backoffice decide pelo corpo, não pelo status.
 */
export const TEST_CALL_FAILURE_STATUS = 503;

function sendTestCallFailure(res: ServerResponse, failure: TestCallChoiceFailure): void {
  const { message } = failure;
  const body: TestCallFailure = {
    error:
      failure.code === 'provider_rejected'
        ? { code: failure.code, message, providerStatus: failure.providerStatus }
        : { code: failure.code, message },
  };
  sendJson(res, TEST_CALL_FAILURE_STATUS, body);
}

/** Teto do corpo da chamada de teste: o prompt do contrato tem até 4000 caracteres. */
export const MAX_BODY_BYTES = 64 * 1024;

class BodyError extends Error {}

/** Lê o corpo JSON; corpo acima do teto ou JSON inválido vira BodyError (bad_request). */
async function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) throw new BodyError('Corpo grande demais');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BodyError('Corpo não é JSON válido');
  }
}

const NO_BODY = Symbol('sem corpo');

/** Lê o corpo da rota; se ele não serve, já responde bad_request e devolve NO_BODY. */
async function readBody(
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes: number,
): Promise<unknown> {
  try {
    return await readJson(req, maxBytes);
  } catch (error) {
    if (!(error instanceof BodyError)) throw error;
    sendError(res, 'bad_request', error.message);
    return NO_BODY;
  }
}

type Context = {
  env: ServerEnv;
  models: ModelSet;
  db: Db;
  executions: ExecutionLog;
  readPublished: ReadPublished | undefined;
  imageModels: ImageModelSource | undefined;
  uploadImage: UploadImage | undefined;
  settings: SettingsContext | undefined;
  testChoice: TestCallChoiceContext | undefined;
  logger: Logger | undefined;
};

async function route(
  {
    env,
    models,
    db,
    executions,
    readPublished,
    imageModels,
    uploadImage,
    settings,
    testChoice,
    logger,
  }: Context,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://generator');
  if (pathname === '/health' && req.method === 'GET') {
    const health = HealthSchema.parse({
      status: 'ok',
      version: env.GENERATOR_VERSION,
      contractVersion: CONTRACT_VERSION,
    });
    sendJson(res, 200, health);
    return;
  }
  if (!hasBearer(req.headers.authorization, env.GENERATOR_SERVICE_TOKEN)) {
    sendError(res, 'unauthorized', 'Credencial ausente ou inválida');
    return;
  }
  if (pathname === TEST_CALL_PATH && req.method === 'POST') {
    const body = await readBody(req, res, MAX_BODY_BYTES);
    if (body === NO_BODY) return;
    const result = await testCall(models.default, body, { logger, choice: testChoice });
    if (result.ok) {
      sendJson(res, 200, result.value);
    } else if (isChoiceFailure(result)) {
      sendTestCallFailure(res, result);
    } else {
      sendError(res, result.code, result.message);
    }
    return;
  }
  if (pathname === RUN_RECIPE_PATH && req.method === 'POST') {
    const body = await readBody(req, res, RUN_MAX_BODY_BYTES);
    if (body === NO_BODY) return;
    const result = await runRecipe(models, executions, body, {
      logger,
      ...(readPublished === undefined ? {} : { readPublished }),
    });
    if (result.ok) sendJson(res, 200, result.value);
    else sendRunRecipeError(res, result);
    return;
  }
  if (pathname === REGENERATE_IMAGE_PATH && req.method === 'POST') {
    const body = await readBody(req, res, RUN_MAX_BODY_BYTES);
    if (body === NO_BODY) return;
    if (imageModels === undefined || uploadImage === undefined) {
      sendError(res, 'internal', 'Geração de imagem não configurada');
      return;
    }
    const result = await regenerateImage(
      { models, imageModels, log: executions, uploadImage },
      body,
      { logger },
    );
    if (result.ok) sendJson(res, 200, result.value);
    else sendRunRecipeError(res, result);
    return;
  }
  if (pathname === SETTINGS_PATH && (req.method === 'GET' || req.method === 'PUT')) {
    if (settings === undefined) {
      sendError(res, 'internal', 'Configuração do provedor de IA não disponível');
      return;
    }
    let result;
    if (req.method === 'GET') {
      result = await readSettings(settings);
    } else {
      const body = await readBody(req, res, MAX_BODY_BYTES);
      if (body === NO_BODY) return;
      result = await saveSettings(settings, body, { logger });
    }
    if (result.ok) sendJson(res, 200, result.value);
    else sendError(res, result.code, result.message);
    return;
  }
  const production = matchProductionRoute(req.method, pathname);
  if (production === 'bad_request') {
    sendError(res, 'bad_request', 'Caminho com codificação inválida');
    return;
  }
  if (production !== null) {
    if (production.kind === 'produce') {
      const body = await readBody(req, res, PRODUCE_MAX_BODY_BYTES);
      if (body === NO_BODY) return;
      const result = await produceArticle(db, body, {
        maxRunning: env.GENERATOR_MAX_RUNNING_PRODUCTIONS,
        maxAttempts: env.PRODUCTION_STAGE_MAX_ATTEMPTS,
      });
      if (result.ok) sendJson(res, 200, result.value);
      else sendRunRecipeError(res, result);
      return;
    }
    const result = await getProductionProgress(db, production.id);
    if (result.ok) sendJson(res, 200, result.value);
    else sendError(res, result.code, result.message);
    return;
  }
  const query = req.method === 'GET' ? matchQueryRoute(pathname) : null;
  if (query === 'bad_request') {
    sendError(res, 'bad_request', 'Caminho com codificação inválida');
    return;
  }
  if (query !== null) {
    const result = await runQuery(db, query, searchParams);
    if (result.ok) sendJson(res, 200, result.value);
    else sendError(res, result.code, result.message);
    return;
  }
  sendError(res, 'not_found', 'Rota inexistente');
}

export type ServerOptions = {
  /** Registro de execuções; por padrão, o do Postgres sobre o mesmo Db. */
  executions?: ExecutionLog;
  /** Relato do erro inesperado; por padrão, o Sentry (sem DSN, não faz nada). */
  report?: ReportFailure;
  /**
   * Leitor do publicado para a receita que declara os títulos (o do Backoffice, montado no boot).
   * Sem ele, essa receita responde internal.
   */
  readPublished?: ReadPublished;
  /** O modelo de imagem em vigor, lido a cada pedido; sem ele, outra imagem responde internal. */
  imageModels?: ImageModelSource;
  /** Gravação e registro do envio da imagem gerada; sem ela, outra imagem responde internal. */
  uploadImage?: UploadImage;
  /**
   * O que a configuração do provedor de IA precisa do boot: o que vale na instalação (LLM_MODEL e
   * LLM_RECIPE_MODELS) e a disponibilidade de cada provedor, já como booleano. O armazenamento é,
   * por padrão, o do Postgres sobre o mesmo Db. Sem ela, as rotas de configuração respondem internal.
   */
  settings?: {
    installation: InstallationSettings;
    availability: ProviderAvailability;
    /** Disponibilidade dos provedores de imagem; sem ela, nenhum tem chave. */
    imageAvailability?: ImageProviderAvailability;
    store?: SettingsStore;
    /**
     * Resolve o modelo de uma escolha a testar (`/v1/test-call` com `provider` e `model`), com a
     * chave do provedor guardada dentro. Sem ele, o pedido com escolha responde internal.
     */
    resolveModel?: (modelId: string) => ResolvedModel;
  };
};

export function createGeneratorServer(
  env: ServerEnv,
  models: ModelSet,
  db: Db,
  logger?: Logger,
  {
    executions = createExecutionLog(db),
    report = reportToSentry,
    readPublished,
    imageModels,
    uploadImage,
    settings,
  }: ServerOptions = {},
): Server {
  const settingsContext: SettingsContext | undefined =
    settings === undefined
      ? undefined
      : {
          installation: settings.installation,
          availability: settings.availability,
          imageAvailability: settings.imageAvailability ?? imageProviderAvailability({}),
          store: settings.store ?? createSettingsStore(db),
        };
  const testChoice: TestCallChoiceContext | undefined =
    settings?.resolveModel === undefined
      ? undefined
      : { availability: settings.availability, resolveModel: settings.resolveModel };
  return createServer((req, res) => {
    route(
      {
        env,
        models,
        db,
        executions,
        readPublished,
        imageModels,
        uploadImage,
        settings: settingsContext,
        testChoice,
        logger,
      },
      req,
      res,
    ).catch((error: unknown) => {
      logger?.error({ err: error, method: req.method, url: req.url }, 'falha ao responder');
      const path = (req.url ?? '/').split(/[?#]/, 1)[0] ?? '/';
      report({ error, tags: { method: req.method ?? 'desconhecido', route: path } });
      if (!res.headersSent) sendError(res, 'internal', 'Erro interno do motor');
      else res.destroy();
    });
  });
}
