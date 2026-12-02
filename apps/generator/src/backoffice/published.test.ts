import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { StageError } from '../pipelines/pipeline.ts';
import { createPublishedReader } from './published.ts';

const BASE_URL = 'http://backoffice-web:3000';
const TOKEN = 'token-do-motor-para-o-backoffice-0001';

const fixture = (site: string) =>
  readFile(
    new URL(import.meta.resolve(`@orakel/content-model/fixtures/v1/${site}.ndjson`)),
    'utf8',
  );

/** fetch falso: guarda cada chamada e responde o que o teste mandar. */
function fakeFetch(reply: () => Response | Promise<Response>) {
  return vi.fn<typeof fetch>(() => Promise.resolve(reply()));
}

const messageOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(StageError);
    return (error as Error).message;
  }
  throw new Error('a leitura deveria falhar');
};

describe('createPublishedReader', () => {
  it('lê o snapshot do site com GET na rota de exportação e o token no Bearer', async () => {
    const body = await fixture('exemplo-a');
    const fetch = fakeFetch(() => new Response(body));
    const read = createPublishedReader({ baseUrl: BASE_URL, token: TOKEN, fetch });

    const snapshot = await read('exemplo-a');

    expect(snapshot.header.site).toBe('exemplo-a');
    expect(snapshot.end.counts.content).toBe(snapshot.contents.length);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(`${BASE_URL}/api/export/v1/sites/exemplo-a/snapshot`);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it.each([
    ['token recusado', 401, 'http.401'],
    ['site inexistente', 404, 'http.404'],
    ['Backoffice com erro', 500, 'http.500'],
  ])('%s vira StageError com o código, sem o token', async (_, status, code) => {
    const read = createPublishedReader({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: fakeFetch(() => new Response(null, { status })),
    });
    const message = await messageOf(read('exemplo-a'));
    expect(message).toContain(code);
    expect(message).toContain('exemplo-a');
    expect(message).not.toContain(TOKEN);
  });

  it('Backoffice fora do ar vira StageError, sem o token', async () => {
    const offline = vi.fn<typeof fetch>(() =>
      Promise.reject(new TypeError(`fetch failed (Bearer ${TOKEN})`)),
    );
    const read = createPublishedReader({ baseUrl: BASE_URL, token: TOKEN, fetch: offline });
    const message = await messageOf(read('exemplo-a'));
    expect(message).toContain('network');
    expect(message).not.toContain(TOKEN);
  });

  it('snapshot cortado vira StageError', async () => {
    const body = (await fixture('exemplo-a')).trimEnd().split('\n').slice(0, -1).join('\n');
    const read = createPublishedReader({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: fakeFetch(() => new Response(body)),
    });
    await expect(read('exemplo-a')).rejects.toThrow(StageError);
  });
});
