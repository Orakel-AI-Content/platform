import { describe, expect, it, vi } from 'vitest';
import type { GeneratedImage } from '../llm/image.ts';
import { StageError } from '../pipelines/pipeline.ts';
import { UploadStoreError } from '../storage/uploads.ts';
import { memoryUploadStore } from '../testing/memory-uploads.ts';
import {
  createImageStore,
  createImageUploader,
  MEDIA_UPLOADS_PATH,
  type MediaUploadsTarget,
} from './media-uploads.ts';

const BASE_URL = 'http://backoffice-web:3000';
const TOKEN = 'token-do-motor-para-o-backoffice-0001';
const SITE = 'jardim';
const PNG: GeneratedImage = {
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  mediaType: 'image/png',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

type Call = { method: string; url: URL; authorization: string | null; body: unknown };

/** Backoffice simulado: o registro responde `register`; cada consulta, o próximo de `states`. */
function backoffice(register: () => Response, states: (() => Response)[]) {
  const calls: Call[] = [];
  let next = 0;
  const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
    const url = new URL(
      input instanceof URL ? input.href : typeof input === 'string' ? input : input.url,
    );
    const method = init?.method ?? 'GET';
    calls.push({
      method,
      url,
      authorization: new Headers(init?.headers).get('authorization'),
      body: init?.body === undefined ? undefined : JSON.parse(init.body as string),
    });
    if (method === 'POST') return Promise.resolve(register());
    const state = states[Math.min(next, states.length - 1)];
    next += 1;
    if (state === undefined) throw new Error('consulta sem estado simulado');
    return Promise.resolve(state());
  });
  return { fetch, calls };
}

function setup(
  register: () => Response,
  states: (() => Response)[],
  target: Partial<MediaUploadsTarget> = {},
) {
  const store = memoryUploadStore();
  const office = backoffice(register, states);
  let clock = 0;
  const sleep = vi.fn((ms: number) => {
    clock += ms;
    return Promise.resolve();
  });
  const storeImage = createImageStore(store, {
    baseUrl: BASE_URL,
    token: TOKEN,
    fetch: office.fetch,
    sleep,
    now: () => clock,
    pollIntervalMs: 1_000,
    readyTimeoutMs: 5_000,
    ...target,
  });
  return { store, storeImage, sleep, ...office };
}

const processing = () => json(200, { uploadKey: 'x', status: 'processando' });
const created = () => json(201, { uploadKey: 'x', status: 'processando' });

const messageOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(StageError);
    return (error as Error).message;
  }
  throw new Error('a guarda deveria falhar');
};

describe('createImageStore', () => {
  it('grava, registra a mesma chave e devolve o id da mídia pronta', async () => {
    const { store, storeImage, calls, sleep } = setup(created, [
      processing,
      () => json(200, { uploadKey: 'x', status: 'pronta', mediaId: 77 }),
    ]);

    expect(await storeImage(SITE, PNG)).toEqual({ mediaId: 77 });

    const [key] = [...store.objects.keys()];
    expect(key).toMatch(/^uploads\/jardim\/[0-9a-f-]{36}\.png$/);
    expect(store.objects.get(key ?? '')).toEqual(PNG.bytes);

    const [register, ...polls] = calls;
    expect(register?.method).toBe('POST');
    expect(register?.url.href).toBe(`${BASE_URL}${MEDIA_UPLOADS_PATH}`);
    expect(register?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(register?.body).toEqual({
      siteId: SITE,
      uploadKey: key,
      originalName: key?.slice('uploads/jardim/'.length),
    });
    expect(polls).toHaveLength(2);
    for (const poll of polls) {
      expect(poll.method).toBe('GET');
      expect(poll.url.pathname).toBe(MEDIA_UPLOADS_PATH);
      expect(poll.url.searchParams.get('siteId')).toBe(SITE);
      expect(poll.url.searchParams.get('key')).toBe(key);
      expect(poll.authorization).toBe(`Bearer ${TOKEN}`);
    }
    expect(sleep).toHaveBeenCalledOnce();
  });

  it('grava o arquivo antes de registrar', async () => {
    const order: string[] = [];
    const store = memoryUploadStore();
    const storeImage = createImageStore(
      {
        putUpload: async (input) => {
          order.push('put');
          return store.putUpload(input);
        },
      },
      {
        baseUrl: BASE_URL,
        token: TOKEN,
        fetch: (_input, init) => {
          order.push(init?.method ?? 'GET');
          return Promise.resolve(
            init?.method === 'POST' ? created() : json(200, { status: 'pronta', mediaId: 1 }),
          );
        },
      },
    );
    await storeImage(SITE, PNG);
    expect(order).toEqual(['put', 'POST', 'GET']);
  });

  it('aceita o 200 da repetição do registro', async () => {
    const { storeImage } = setup(processing, [
      () => json(200, { uploadKey: 'x', status: 'pronta', mediaId: 5 }),
    ]);
    expect(await storeImage(SITE, PNG)).toEqual({ mediaId: 5 });
  });

  it('escolhe a extensão pelo tipo da imagem', async () => {
    const { store, storeImage } = setup(created, [
      () => json(200, { status: 'pronta', mediaId: 1 }),
    ]);
    await storeImage(SITE, { bytes: new Uint8Array([1]), mediaType: 'image/webp' });
    expect([...store.objects.keys()][0]).toMatch(/\.webp$/);
  });

  it('envio recusado vira StageError com o motivo', async () => {
    const { storeImage } = setup(created, [
      processing,
      () => json(200, { uploadKey: 'x', status: 'recusada', reason: 'Imagem corrompida' }),
    ]);
    expect(await messageOf(storeImage(SITE, PNG))).toBe(
      'Envio de mídia do site jardim recusado: Imagem corrompida',
    );
  });

  it('estado que não sai de processando no prazo vira StageError de prazo', async () => {
    const { storeImage, calls, sleep } = setup(created, [processing]);
    expect(await messageOf(storeImage(SITE, PNG))).toMatch(
      /^Envio de mídia do site jardim: prazo de 5000 ms estourado/,
    );
    // Consulta em 0, 1000, …, 5000: a última, já no prazo, ainda é feita.
    expect(calls.filter((call) => call.method === 'GET')).toHaveLength(6);
    expect(sleep).toHaveBeenCalledTimes(5);
  });

  it.each([
    [
      'chave recusada',
      422,
      { title: 'Envio recusado', issues: [{ code: 'media.key_invalid', message: TOKEN }] },
      'Registro do envio de mídia do site jardim recusado (422): Envio recusado [media.key_invalid]',
    ],
    [
      'site inexistente',
      404,
      { title: 'Site não encontrado' },
      'Registro do envio de mídia do site jardim recusado (404): Site não encontrado',
    ],
    ['token recusado', 401, undefined, 'Registro do envio de mídia do site jardim recusado (401)'],
  ])(
    'registro com %s vira StageError com status e códigos',
    async (_label, status, body, message) => {
      const { storeImage, calls } = setup(() => json(status, body), [processing]);
      const text = await messageOf(storeImage(SITE, PNG));
      expect(text).toBe(message);
      expect(text).not.toContain(TOKEN);
      expect(calls).toHaveLength(1);
    },
  );

  it('consulta recusada vira StageError', async () => {
    const { storeImage } = setup(created, [() => json(404, { title: 'Envio não encontrado' })]);
    expect(await messageOf(storeImage(SITE, PNG))).toBe(
      'Consulta do envio de mídia do site jardim recusado (404): Envio não encontrado',
    );
  });

  it('consulta com estado desconhecido vira StageError', async () => {
    const { storeImage } = setup(created, [() => json(200, { status: 'pronta' })]);
    expect(await messageOf(storeImage(SITE, PNG))).toBe(
      'Consulta do envio de mídia do site jardim: resposta 200 sem um estado conhecido',
    );
  });

  it.each([
    ['rede', new TypeError(`fetch failed ${TOKEN}`)],
    ['prazo', new DOMException('The operation timed out.', 'TimeoutError')],
  ])('Backoffice inacessível (%s) vira StageError sem a mensagem do fetch', async (kind, error) => {
    const store = memoryUploadStore();
    const storeImage = createImageStore(store, {
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: () => Promise.reject(error),
    });
    const text = await messageOf(storeImage(SITE, PNG));
    expect(text).toBe(
      `Registro do envio de mídia do site jardim: Backoffice inacessível (${kind})`,
    );
    expect(text).not.toContain(TOKEN);
  });

  it('falha do armazenamento vira StageError sem registrar', async () => {
    const { store, storeImage, calls } = setup(created, [processing]);
    store.failNext(new UploadStoreError('InvalidAccessKeyId', 403));
    expect(await messageOf(storeImage(SITE, PNG))).toBe(
      'Gravação da imagem do site jardim: O armazenamento recusou o envio (InvalidAccessKeyId, HTTP 403)',
    );
    expect(calls).toHaveLength(0);
  });

  it('erro qualquer do armazenamento perde a mensagem', async () => {
    const { store, storeImage } = setup(created, [processing]);
    store.failNext(new Error(`credencial ${TOKEN}`));
    const text = await messageOf(storeImage(SITE, PNG));
    expect(text).toBe('Gravação da imagem do site jardim: falha do armazenamento');
  });

  it('tipo de imagem fora dos aceitos vira StageError sem gravar nada', async () => {
    const { store, storeImage, calls } = setup(created, [processing]);
    expect(
      await messageOf(storeImage(SITE, { bytes: new Uint8Array([1]), mediaType: 'image/gif' })),
    ).toMatch(/^Imagem do site jardim: tipo image\/gif fora dos aceitos/);
    expect(store.objects.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('site inválido vira StageError sem gravar nada', async () => {
    const { store, storeImage, calls } = setup(created, [processing]);
    expect(await messageOf(storeImage('../outro', PNG))).toMatch(/^Gravação da imagem do site/);
    expect(store.objects.size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('createImageUploader', () => {
  function uploader(register: () => Response) {
    const store = memoryUploadStore();
    const office = backoffice(register, []);
    const uploadImage = createImageUploader(store, {
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: office.fetch,
    });
    return { store, uploadImage, ...office };
  }

  it('grava, registra a mesma chave e devolve a chave, sem consultar o estado', async () => {
    const { store, uploadImage, calls } = uploader(created);

    const { uploadKey } = await uploadImage(SITE, PNG);

    expect([...store.objects.keys()]).toEqual([uploadKey]);
    expect(uploadKey).toMatch(/^uploads\/jardim\/[0-9a-f-]{36}\.png$/);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      authorization: `Bearer ${TOKEN}`,
      body: { siteId: SITE, uploadKey },
    });
    expect(calls[0]?.url.pathname).toBe(MEDIA_UPLOADS_PATH);
  });

  it('falha do armazenamento vira StageError, sem registrar nada', async () => {
    const { store, uploadImage, calls } = uploader(created);
    store.failNext(new UploadStoreError('AccessDenied', 403));

    await expect(uploadImage(SITE, PNG)).rejects.toBeInstanceOf(StageError);
    expect(calls).toHaveLength(0);
  });

  it('registro recusado vira StageError com o status, sem o token', async () => {
    const { uploadImage } = uploader(() => json(422, { title: 'Envio recusado' }));

    const message = await messageOf(uploadImage(SITE, PNG));
    expect(message).toContain('422');
    expect(message).not.toContain(TOKEN);
  });
});
