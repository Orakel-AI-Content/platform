import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  ErrorResponseSchema,
  TestCallRequestSchema,
  TestCallResponseSchema,
  type ErrorResponse,
  type TestCallResponse,
} from '@orakel/generator-contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_CALL_PATH, testCall } from '../../src/domain/generator/client.ts';

// Cliente do motor contra um servidor HTTP de verdade que responde pelo
// @orakel/generator-contract: o servidor valida o pedido e a própria resposta com os mesmos
// schemas que o motor usa, então um desvio de qualquer um dos lados quebra este teste. Sem banco.

const TOKEN = 'b'.repeat(32);

/** Como o motor deve se comportar em cada rodada. */
type Mode = 'ok' | 'slow' | 'off-contract';
let mode: Mode = 'ok';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, error: ErrorResponse['error']): void {
  send(res, status, ErrorResponseSchema.parse({ error }));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let raw = '';
  for await (const chunk of req) raw += String(chunk);
  return JSON.parse(raw) as unknown;
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST' || req.url !== TEST_CALL_PATH) {
    sendError(res, 404, { code: 'not_found', message: 'rota desconhecida' });
    return;
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    sendError(res, 401, { code: 'unauthorized', message: 'credencial inválida' });
    return;
  }
  const request = TestCallRequestSchema.safeParse(await readBody(req));
  if (!request.success) {
    sendError(res, 400, { code: 'bad_request', message: 'pedido fora do contrato' });
    return;
  }
  if (mode === 'slow') return; // nunca responde: o cliente desiste pelo prazo
  if (mode === 'off-contract') {
    send(res, 200, { text: 'sem modelo nem uso' });
    return;
  }
  const response: TestCallResponse = {
    text: `eco: ${request.data.prompt}`,
    model: 'fixture',
    usage: { inputTokens: 4, outputTokens: 2 },
  };
  send(res, 200, TestCallResponseSchema.parse(response));
}

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('cliente do motor contra servidor no contrato', () => {
  it('chamada de teste devolve o texto, o modelo e o uso', async () => {
    mode = 'ok';
    expect(await testCall({ baseUrl, token: TOKEN }, 'Diga olá.')).toEqual({
      ok: true,
      value: {
        text: 'eco: Diga olá.',
        model: 'fixture',
        usage: { inputTokens: 4, outputTokens: 2 },
      },
    });
  });

  it('credencial errada: o motor a recusa e a falha não traz o valor', async () => {
    mode = 'ok';
    const wrong = 'x'.repeat(32);
    const result = await testCall({ baseUrl, token: wrong }, 'Diga olá.');
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'unauthorized',
        message: 'o motor recusou a credencial do Backoffice (HTTP 401)',
      },
    });
    expect(JSON.stringify(result)).not.toContain(wrong);
  });

  it('resposta fora do contrato vira falha, não é repassada', async () => {
    mode = 'off-contract';
    expect(await testCall({ baseUrl, token: TOKEN }, 'Diga olá.')).toMatchObject({
      ok: false,
      error: { kind: 'contract' },
    });
  });

  it('motor que não responde: falha dentro do prazo', async () => {
    mode = 'slow';
    const started = Date.now();
    const result = await testCall({ baseUrl, token: TOKEN, timeoutMs: 300 }, 'Diga olá.');
    expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('motor inalcançável (porta fechada): falha sem esperar o prazo', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const result = await testCall(
      { baseUrl: `http://127.0.0.1:${String(port)}`, token: TOKEN },
      'Diga olá.',
    );
    expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
  });
});
