// Servidor HTTP do motor (ADR 0034), em node:http sem framework. Recebe o ambiente já
// validado e não lê process.env: os testes sobem um servidor real em porta efêmera.
//
//   GET /health          público, devolve HealthSchema (o Backoffice e o compose conferem)
//   o resto              exige Authorization: Bearer <GENERATOR_SERVICE_TOKEN>; sem ele, 401
//   POST /v1/test-call   chamada de teste ao LLM (routes/test-call.ts)
//
// O modelo do LLM chega resolvido do boot (llm/model.ts), e os testes injetam o fixture.
// Toda resposta segue o @orakel/generator-contract, inclusive as de erro.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  CONTRACT_VERSION,
  HealthSchema,
  type ErrorCode,
  type ErrorResponse,
} from '@orakel/generator-contract';
import type { Logger } from 'pino';
import type { Env } from './env.ts';
import type { ResolvedModel } from './llm/model.ts';
import { TEST_CALL_PATH, testCall } from './routes/test-call.ts';

export type ServerEnv = Pick<Env, 'GENERATOR_VERSION' | 'GENERATOR_SERVICE_TOKEN'>;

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

/** Teto do corpo: o prompt do contrato tem até 4000 caracteres. */
export const MAX_BODY_BYTES = 64 * 1024;

class BodyError extends Error {}

/** Lê o corpo JSON; corpo grande demais ou JSON inválido vira BodyError (bad_request). */
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new BodyError('Corpo grande demais');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BodyError('Corpo não é JSON válido');
  }
}

type Context = { env: ServerEnv; model: ResolvedModel; logger: Logger | undefined };

async function route(
  { env, model, logger }: Context,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { pathname } = new URL(req.url ?? '/', 'http://generator');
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
    let body: unknown;
    try {
      body = await readJson(req);
    } catch (error) {
      if (!(error instanceof BodyError)) throw error;
      sendError(res, 'bad_request', error.message);
      return;
    }
    const result = await testCall(model, body, { logger });
    if (result.ok) sendJson(res, 200, result.value);
    else sendError(res, result.code, result.message);
    return;
  }
  sendError(res, 'not_found', 'Rota inexistente');
}

export function createGeneratorServer(
  env: ServerEnv,
  model: ResolvedModel,
  logger?: Logger,
): Server {
  return createServer((req, res) => {
    route({ env, model, logger }, req, res).catch((error: unknown) => {
      logger?.error({ err: error, method: req.method, url: req.url }, 'falha ao responder');
      if (!res.headersSent) sendError(res, 'internal', 'Erro interno do motor');
      else res.destroy();
    });
  });
}
