import type { ArticleAssessment } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';
import { StageError } from '../pipelines/pipeline.ts';
import {
  CONTENTS_PATH,
  createContentDeliverer,
  DeliveryRefusedError,
  type Delivery,
} from './contents.ts';

const BASE_URL = 'http://backoffice-web:3000';
const TOKEN = 'token-do-motor-para-o-backoffice-0001';
const ARTICLE_TEXT = 'Texto secreto do artigo de exemplo';

const delivery: Delivery = {
  siteId: 'exemplo-a',
  deliveryKey: 'production:7',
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
};

const assessment: ArticleAssessment = {
  score: 4,
  criteria: {
    estrutura_blocos: 'Intertítulos claros.',
    tamanho: 'Adequado.',
    valor_original: 'Traz exemplos próprios.',
    trechos_repetidos: 'Nenhum.',
    links_internos: 'Todos do site.',
  },
  opinion: {
    valor_original: { verdict: 'atende', justification: 'Ok.', excerpts: ['Artigo'] },
    politicas_anuncios_afiliados: { verdict: 'atende', justification: 'Ok.', excerpts: ['Artigo'] },
    linha_editorial: { verdict: 'atende', justification: 'Ok.', excerpts: ['Artigo'] },
  },
  manipulationSignals: [],
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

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
  throw new Error('a entrega deveria falhar');
};

describe('createContentDeliverer', () => {
  it('cria o conteúdo com POST na rota interna, o token no Bearer e a chave da produção', async () => {
    const fetch = fakeFetch(() => json(201, { id: 42, version: 1 }));
    const deliver = createContentDeliverer({ baseUrl: BASE_URL, token: TOKEN, fetch });

    expect(await deliver(delivery)).toEqual({ id: 42 });

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect((url as URL).href).toBe(`${BASE_URL}${CONTENTS_PATH}`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init?.body as string)).toEqual({
      siteId: 'exemplo-a',
      deliveryKey: 'production:7',
      content: delivery.content,
    });
    expect(JSON.parse(init?.body as string)).not.toHaveProperty('assessment');
  });

  it('com a avaliação, manda-a no corpo ao lado do conteúdo', async () => {
    const fetch = fakeFetch(() => json(201, { id: 42, version: 1 }));
    const deliver = createContentDeliverer({ baseUrl: BASE_URL, token: TOKEN, fetch });

    expect(await deliver({ ...delivery, assessment })).toEqual({ id: 42 });

    const [, init] = fetch.mock.calls[0] ?? [];
    expect(JSON.parse(init?.body as string)).toEqual({
      siteId: 'exemplo-a',
      deliveryKey: 'production:7',
      content: delivery.content,
      assessment,
    });
  });

  it('aceita o 200 da repetição da chave, com o conteúdo já criado', async () => {
    const deliver = createContentDeliverer({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: fakeFetch(() => json(200, { id: 42, version: 1 })),
    });
    expect(await deliver(delivery)).toEqual({ id: 42 });
  });

  it.each([
    [
      'conteúdo inválido',
      422,
      {
        title: 'Conteúdo inválido',
        issues: [{ code: 'schema.too_small', message: ARTICLE_TEXT, path: [] }],
      },
      ['422', 'Conteúdo inválido', 'schema.too_small'],
    ],
    ['site inexistente', 404, { title: 'Site não encontrado' }, ['404', 'Site não encontrado']],
    ['token recusado', 401, { title: 'Token do gerador inválido' }, ['401']],
    ['Backoffice com erro', 500, null, ['500']],
  ])(
    '%s vira StageError com o status, sem o token nem o artigo',
    async (_, status, body, parts) => {
      const deliver = createContentDeliverer({
        baseUrl: BASE_URL,
        token: TOKEN,
        fetch: fakeFetch(() => json(status, body)),
      });
      const message = await messageOf(deliver(delivery));
      for (const part of parts) expect(message).toContain(part);
      expect(message).toContain('exemplo-a');
      expect(message).not.toContain(TOKEN);
      expect(message).not.toContain(ARTICLE_TEXT);
    },
  );

  it('a recusa carrega o status e os códigos das issues, sem repetição', async () => {
    const deliver = createContentDeliverer({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: fakeFetch(() =>
        json(422, {
          title: 'Conteúdo inválido',
          issues: [
            { code: 'content.slug_in_use', message: 'x', path: ['slug'] },
            { code: 'content.slug_in_use', message: 'y', path: ['slug'] },
          ],
        }),
      ),
    });
    const error = await deliver(delivery).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DeliveryRefusedError);
    expect(error).toBeInstanceOf(StageError);
    expect(error).toMatchObject({ status: 422, codes: ['content.slug_in_use'] });
  });

  it('resposta de sucesso sem o id vira StageError', async () => {
    const deliver = createContentDeliverer({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: fakeFetch(() => json(201, { version: 1 })),
    });
    expect(await messageOf(deliver(delivery))).toContain('sem o id');
  });

  it('Backoffice fora do ar vira StageError, sem o token nem a mensagem da rede', async () => {
    const offline = vi.fn<typeof fetch>(() =>
      Promise.reject(new TypeError(`fetch failed (Bearer ${TOKEN}) ${ARTICLE_TEXT}`)),
    );
    const deliver = createContentDeliverer({ baseUrl: BASE_URL, token: TOKEN, fetch: offline });
    const message = await messageOf(deliver(delivery));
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
    const deliver = createContentDeliverer({
      baseUrl: BASE_URL,
      token: TOKEN,
      timeoutMs: 10,
      fetch: slow,
    });
    expect(await messageOf(deliver(delivery))).toContain('inacessível (prazo)');
  });
});
