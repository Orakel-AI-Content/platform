import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET, POST } from './route.ts';

// Tradução HTTP das rotas de envio do motor: token, envelope, status de cada recusa e forma do
// estado. O registro e a leitura em si são do teste de contrato (media-upload.contract.test.ts).

const BUILD_TOKEN = 'b'.repeat(32);
const PREVIEW_TOKEN = 'p'.repeat(32);
const GENERATOR_TOKEN = 'g'.repeat(32);

const KEY = 'uploads/exemplo-a/0b5f2c1e-7d3a-4f6b-9c8e-1a2b3c4d5e6f.png';

const { getDb, registerUpload, getUploads } = vi.hoisted(() => ({
  getDb: vi.fn(),
  registerUpload: vi.fn(),
  getUploads: vi.fn(),
}));
vi.mock('@/db/client.ts', () => ({ getDb }));
vi.mock('@/domain/media/upload.ts', () => ({ registerUpload, getUploads }));
vi.mock('@/lib/s3.ts', () => ({ createS3Client: vi.fn(), s3ObjectStore: vi.fn(() => ({})) }));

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

beforeEach(() => {
  getDb.mockReset();
  getDb.mockReturnValue({ db: {} });
  registerUpload.mockReset();
  getUploads.mockReset();
});

const auth = (token?: string): Record<string, string> =>
  token === undefined ? {} : { authorization: `Bearer ${token}` };

function register(body: string, token?: string): Promise<Response> {
  return POST(
    new Request('http://backoffice/api/internal/v1/media-uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth(token) },
      body,
    }),
  );
}

function state(query: string, token?: string): Promise<Response> {
  return GET(
    new Request(`http://backoffice/api/internal/v1/media-uploads?${query}`, {
      headers: auth(token),
    }),
  );
}

const valid = JSON.stringify({ siteId: 'exemplo-a', uploadKey: KEY, originalName: 'capa.png' });
const validQuery = new URLSearchParams({ siteId: 'exemplo-a', key: KEY }).toString();

describe.each([
  ['POST', () => register(valid, undefined), (token: string) => register(valid, token)],
  ['GET', () => state(validQuery, undefined), (token: string) => state(validQuery, token)],
])('%s /api/internal/v1/media-uploads sem o token do gerador', (_method, without, withToken) => {
  it.each([
    ['sem token', without],
    ['com o token do build', () => withToken(BUILD_TOKEN)],
    ['com o token da visualização', () => withToken(PREVIEW_TOKEN)],
  ])('responde 401 %s, sem abrir o banco', async (_name, call) => {
    const response = await call();
    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe('POST /api/internal/v1/media-uploads', () => {
  it.each([
    ['não JSON', '{'],
    ['sem siteId', JSON.stringify({ uploadKey: KEY, originalName: 'capa.png' })],
    ['sem chave', JSON.stringify({ siteId: 'exemplo-a', originalName: 'capa.png' })],
    ['sem nome', JSON.stringify({ siteId: 'exemplo-a', uploadKey: KEY })],
    [
      'com chave que não é texto',
      JSON.stringify({ siteId: 'exemplo-a', uploadKey: 1, originalName: 'x' }),
    ],
  ])('corpo %s responde 400, sem abrir o banco', async (_name, body) => {
    const response = await register(body, GENERATOR_TOKEN);
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(getDb).not.toHaveBeenCalled();
  });

  it('responde 201 na criação, com o estado processando', async () => {
    registerUpload.mockResolvedValue({ ok: true, value: { uploadKey: KEY, created: true } });

    const response = await register(valid, GENERATOR_TOKEN);

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ uploadKey: KEY, status: 'processando' });
    expect(registerUpload.mock.calls[0]?.slice(1)).toEqual([
      { email: 'generator', roles: ['editor'] },
      'exemplo-a',
      { uploadKey: KEY, originalName: 'capa.png' },
    ]);
  });

  it('responde 200 com o mesmo corpo na repetição', async () => {
    registerUpload.mockResolvedValue({ ok: true, value: { uploadKey: KEY, created: false } });

    const response = await register(valid, GENERATOR_TOKEN);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ uploadKey: KEY, status: 'processando' });
  });

  it('site inexistente responde 404', async () => {
    registerUpload.mockResolvedValue({
      ok: false,
      issues: [{ code: 'site.not_found', path: [], message: 'Site nao-existe não encontrado' }],
    });
    expect((await register(valid, GENERATOR_TOKEN)).status).toBe(404);
  });

  it.each(['media.key_invalid', 'media.name_invalid', 'media.upload_not_found'])(
    'recusa %s responde 422 com o motivo',
    async (code) => {
      registerUpload.mockResolvedValue({ ok: false, issues: [{ code, path: [], message: 'x' }] });

      const response = await register(valid, GENERATOR_TOKEN);

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ status: 422, issues: [{ code }] });
    },
  );
});

describe('GET /api/internal/v1/media-uploads', () => {
  it.each([
    ['sem siteId', new URLSearchParams({ key: KEY }).toString()],
    ['sem chave', new URLSearchParams({ siteId: 'exemplo-a' }).toString()],
  ])('consulta %s responde 400, sem abrir o banco', async (_name, query) => {
    const response = await state(query, GENERATOR_TOKEN);
    expect(response.status).toBe(400);
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each([
    [
      'processando',
      { uploadKey: KEY, status: 'processando', reason: null, mediaId: null },
      { uploadKey: KEY, status: 'processando' },
    ],
    [
      'pronta com o id da mídia',
      { uploadKey: KEY, status: 'pronta', reason: null, mediaId: 12 },
      { uploadKey: KEY, status: 'pronta', mediaId: 12 },
    ],
    [
      'recusada com o motivo',
      { uploadKey: KEY, status: 'recusada', reason: 'Falha no processamento', mediaId: null },
      { uploadKey: KEY, status: 'recusada', reason: 'Falha no processamento' },
    ],
  ])('devolve %s', async (_name, row, expected) => {
    getUploads.mockResolvedValue({ ok: true, value: [row] });

    const response = await state(validQuery, GENERATOR_TOKEN);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(expected);
    expect(getUploads.mock.calls[0]?.slice(1)).toEqual([
      { email: 'generator', roles: ['editor'] },
      'exemplo-a',
      [KEY],
    ]);
  });

  it('envio de outro site, ou inexistente, responde 404', async () => {
    getUploads.mockResolvedValue({ ok: true, value: [] });

    const response = await state(
      new URLSearchParams({ siteId: 'exemplo-b', key: KEY }).toString(),
      GENERATOR_TOKEN,
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
  });
});
