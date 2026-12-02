import { beforeAll, describe, expect, it, vi } from 'vitest';

import { GET as previewSnapshot } from './preview-snapshot/route.ts';
import { GET as buildSnapshot } from './snapshot/route.ts';

// Cada rota aceita só o token dos seus consumidores; a recusa vem antes de abrir o banco.
// O snapshot publicado tem dois (build e motor); o de visualização, um.

const BUILD_TOKEN = 'b'.repeat(32);
const PREVIEW_TOKEN = 'p'.repeat(32);
const GENERATOR_TOKEN = 'g'.repeat(32);

const { getDb, openSnapshot } = vi.hoisted(() => ({
  getDb: vi.fn(() => ({ db: {} })),
  openSnapshot: vi.fn(() => Promise.resolve({ ok: true, value: '{"type":"end"}\n' })),
}));
vi.mock('@/db/client.ts', () => ({ getDb }));
vi.mock('@/domain/export/snapshot.ts', () => ({ openSnapshot }));

beforeAll(() => {
  for (const [name, value] of Object.entries({
    DATABASE_URL: 'postgres://orakel:x@localhost:5432/orakel',
    ACCESS_TEAM_DOMAIN: 'orakel.cloudflareaccess.com',
    ACCESS_JWKS_URL: 'https://orakel.cloudflareaccess.com/cdn-cgi/access/certs',
    ACCESS_AUD: 'aud',
    EXPORT_BUILD_TOKEN: BUILD_TOKEN,
    EXPORT_PREVIEW_TOKEN: PREVIEW_TOKEN,
    GENERATOR_TOKEN,
    S3_ENDPOINT: 'http://localhost:8333',
    S3_ACCESS_KEY_ID: 'k',
    S3_SECRET_ACCESS_KEY: 's',
    PREVIEW_BASE_URL: 'https://preview.orakel.localhost',
    LLM_MODEL: 'fixture',
  })) {
    vi.stubEnv(name, value);
  }
});

function call(route: typeof buildSnapshot, token?: string): Promise<Response> {
  const request = new Request('http://backoffice/api/export/v1/sites/exemplo-a/snapshot', {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  return route(request, { params: Promise.resolve({ site: 'exemplo-a' }) });
}

describe('tokens da API de exportação', () => {
  it.each([
    ['do build', BUILD_TOKEN],
    ['do motor', GENERATOR_TOKEN],
  ])('o snapshot publicado aceita o token %s', async (_, token) => {
    const response = await call(buildSnapshot, token);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8');
  });

  it.each([
    ['da visualização', PREVIEW_TOKEN],
    ['desconhecido', 'x'.repeat(32)],
  ])('o snapshot publicado recusa o token %s', async (_, token) => {
    expect((await call(buildSnapshot, token)).status).toBe(401);
  });

  it('o snapshot publicado recusa a chamada sem token', async () => {
    expect((await call(buildSnapshot)).status).toBe(401);
  });

  it.each([
    ['do build', BUILD_TOKEN],
    ['do motor', GENERATOR_TOKEN],
  ])('o snapshot de visualização recusa o token %s', async (_, token) => {
    expect((await call(previewSnapshot, token)).status).toBe(401);
  });

  it('a recusa vem antes de abrir o banco', async () => {
    getDb.mockClear();
    await call(buildSnapshot, PREVIEW_TOKEN);
    expect(getDb).not.toHaveBeenCalled();
  });
});
