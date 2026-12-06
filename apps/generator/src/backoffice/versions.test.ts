import type { ArticleAssessment } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';
import { StageError } from '../pipelines/pipeline.ts';
import { DeliveryRefusedError } from './contents.ts';
import { createVersionDeliverer, versionsPath, type VersionDelivery } from './versions.ts';

const BASE_URL = 'http://backoffice-web:3000';
const TOKEN = 'token-do-motor-para-o-backoffice-0001';
const ARTICLE_TEXT = 'Texto secreto do artigo corrigido';

const assessment: ArticleAssessment = {
  score: 4,
  criteria: {
    estrutura_blocos: 'Organizado.',
    tamanho: 'Adequado.',
    valor_original: 'Original.',
    trechos_repetidos: 'Nenhum.',
    links_internos: 'Nenhum.',
  },
  opinion: {
    valor_original: { verdict: 'atende', justification: 'Ok.', excerpts: ['Texto'] },
    politicas_anuncios_afiliados: { verdict: 'atende', justification: 'Ok.', excerpts: ['Texto'] },
    linha_editorial: { verdict: 'atende', justification: 'Ok.', excerpts: ['Texto'] },
  },
  manipulationSignals: [],
};

const delivery: VersionDelivery = {
  siteId: 'exemplo-a',
  contentId: 12,
  baseVersion: 3,
  content: {
    kind: 'article',
    title: 'Artigo',
    blocks: [
      {
        n: 1,
        type: 'text',
        content: [{ type: 'paragraph', children: [{ type: 'text', text: ARTICLE_TEXT }] }],
      },
    ],
  },
  assessment,
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function fakeFetch(reply: () => Response | Promise<Response>) {
  return vi.fn<typeof fetch>(() => Promise.resolve(reply()));
}

const errorOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(StageError);
    return error as StageError;
  }
  throw new Error('a entrega deveria falhar');
};

describe('createVersionDeliverer', () => {
  it('grava a versão com POST na rota de versões, o token no Bearer, a base e a avaliação', async () => {
    const fetch = fakeFetch(() => json(201, { id: 12, version: 4 }));
    const deliver = createVersionDeliverer({ baseUrl: BASE_URL, token: TOKEN, fetch });

    expect(await deliver(delivery)).toEqual({ id: 12 });

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect((url as URL).href).toBe(`${BASE_URL}/api/internal/v1/contents/12/versions`);
    expect((url as URL).pathname).toBe(versionsPath(12));
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init?.body as string)).toEqual({
      siteId: 'exemplo-a',
      baseVersion: 3,
      content: delivery.content,
      assessment,
    });
  });

  it('409 vira recusa com o motivo de versão-base desatualizada, sem o token nem o artigo', async () => {
    const deliver = createVersionDeliverer({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: fakeFetch(() =>
        json(409, {
          title: 'Versão-base desatualizada',
          issues: [{ code: 'content.base_outdated', message: ARTICLE_TEXT, path: [] }],
        }),
      ),
    });
    const error = await errorOf(deliver(delivery));
    expect(error).toBeInstanceOf(DeliveryRefusedError);
    expect(error).toMatchObject({ status: 409, codes: ['content.base_outdated'] });
    expect(error.message).toContain('versão-base 3 desatualizada');
    expect(error.message).toContain('conteúdo 12');
    expect(error.message).toContain('exemplo-a');
    expect(error.message).not.toContain(TOKEN);
    expect(error.message).not.toContain(ARTICLE_TEXT);
  });

  it.each([
    [
      'conteúdo inválido',
      422,
      {
        title: 'Conteúdo inválido',
        issues: [
          { code: 'content.unchanged', message: ARTICLE_TEXT, path: [] },
          { code: 'content.unchanged', message: 'de novo', path: [] },
        ],
      },
      ['422', 'Conteúdo inválido', '[content.unchanged]'],
      ['content.unchanged'],
    ],
    ['conteúdo inexistente', 404, { title: 'Site ou conteúdo não encontrado' }, ['404'], []],
    ['token recusado', 401, { title: 'Token do gerador inválido' }, ['401'], []],
    ['Backoffice com erro', 500, null, ['500'], []],
  ])(
    '%s vira recusa com o status e os códigos, sem o token nem o artigo',
    async (_, status, body, parts, codes) => {
      const deliver = createVersionDeliverer({
        baseUrl: BASE_URL,
        token: TOKEN,
        fetch: fakeFetch(() => json(status, body)),
      });
      const error = await errorOf(deliver(delivery));
      expect(error).toBeInstanceOf(DeliveryRefusedError);
      expect(error).toMatchObject({ status, codes });
      for (const part of parts) expect(error.message).toContain(part);
      expect(error.message).not.toContain('desatualizada');
      expect(error.message).not.toContain(TOKEN);
      expect(error.message).not.toContain(ARTICLE_TEXT);
    },
  );

  it.each([
    ['201 sem o id', 201, { version: 4 }],
    ['200, que a rota não responde', 200, { id: 12, version: 4 }],
  ])('%s não é sucesso', async (_, status, body) => {
    const deliver = createVersionDeliverer({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: fakeFetch(() => json(status, body)),
    });
    await errorOf(deliver(delivery));
  });

  it('resposta 201 sem o id vira StageError com esse motivo', async () => {
    const deliver = createVersionDeliverer({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: fakeFetch(() => json(201, { version: 4 })),
    });
    expect((await errorOf(deliver(delivery))).message).toContain('sem o id');
  });

  it('Backoffice fora do ar vira StageError, sem o token nem a mensagem da rede', async () => {
    const offline = vi.fn<typeof fetch>(() =>
      Promise.reject(new TypeError(`fetch failed (Bearer ${TOKEN}) ${ARTICLE_TEXT}`)),
    );
    const deliver = createVersionDeliverer({ baseUrl: BASE_URL, token: TOKEN, fetch: offline });
    const { message } = await errorOf(deliver(delivery));
    expect(message).toContain('inacessível (rede)');
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain(ARTICLE_TEXT);
  });

  it('prazo esgotado vira StageError', async () => {
    const slow = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );
    const deliver = createVersionDeliverer({
      baseUrl: BASE_URL,
      token: TOKEN,
      timeoutMs: 10,
      fetch: slow,
    });
    expect((await errorOf(deliver(delivery))).message).toContain('inacessível (prazo)');
  });
});
