import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { ErrorResponseSchema, HealthSchema } from '@orakel/generator-contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratorServer, hasBearer } from './server.ts';

const TOKEN = 'token-do-backoffice-para-o-motor-0001';

let server: Server;
let base: string;

beforeAll(async () => {
  server = createGeneratorServer({ GENERATOR_VERSION: '1.2.3', GENERATOR_SERVICE_TOKEN: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('GET /health', () => {
  it('responde 200 no formato do contrato, sem credencial', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(HealthSchema.parse(await res.json())).toEqual({
      status: 'ok',
      version: '1.2.3',
      contractVersion: 1,
    });
  });
});

describe('demais rotas', () => {
  it.each([
    ['sem Authorization', undefined],
    ['com token errado', `Bearer ${TOKEN}x`],
    ['com outro esquema', `Basic ${TOKEN}`],
    ['com Bearer vazio', 'Bearer '],
  ])('responde 401 %s', async (_, authorization) => {
    const res = await fetch(`${base}/v1/qualquer`, {
      method: 'POST',
      headers: authorization === undefined ? {} : { authorization },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('unauthorized');
  });

  it('exige credencial também em /health com outro método', async () => {
    const res = await fetch(`${base}/health`, { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('com credencial válida, rota inexistente responde 404 no formato do contrato', async () => {
    const res = await fetch(`${base}/v1/qualquer`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(404);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('not_found');
  });
});

describe('hasBearer', () => {
  it('aceita só o token esperado, em qualquer tamanho', () => {
    expect(hasBearer(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(hasBearer('Bearer curto', TOKEN)).toBe(false);
    expect(hasBearer(`Bearer ${TOKEN}${TOKEN}`, TOKEN)).toBe(false);
    expect(hasBearer(TOKEN, TOKEN)).toBe(false);
    expect(hasBearer(undefined, TOKEN)).toBe(false);
  });
});
