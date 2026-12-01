import { beforeAll, describe, expect, it, vi } from 'vitest';

import { POST } from './route.ts';

// O erro de teste do web só lança com o token do gerador; sem ele, recusa sem lançar.

const BUILD_TOKEN = 'b'.repeat(32);
const PREVIEW_TOKEN = 'p'.repeat(32);
const GENERATOR_TOKEN = 'g'.repeat(32);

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

function call(token?: string): Response {
  return POST(
    new Request('http://backoffice/api/internal/v1/error-test', {
      method: 'POST',
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    }),
  );
}

describe('POST /api/internal/v1/error-test', () => {
  it.each([
    ['sem token', undefined],
    ['com o token do build', BUILD_TOKEN],
    ['com o token da visualização', PREVIEW_TOKEN],
  ])('responde 401 %s, sem lançar', (_name, token) => {
    const response = call(token);
    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
  });

  it('com o token do gerador lança o erro de teste de diagnóstico do web', () => {
    expect(() => call(GENERATOR_TOKEN)).toThrow(/teste de diagnóstico \(web\)/);
  });
});
