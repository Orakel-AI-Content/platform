import { PutObjectCommand, S3ServiceException } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';

import { memoryUploadStore } from '../testing/memory-uploads.ts';
import { s3UploadStore, type S3Sender } from './s3.ts';
import { UploadKeyError, UploadStoreError, uploadKey } from './uploads.ts';

const ID = '0b6a3f0e-8c1d-4c3e-9f5a-2d7e1b4c6a90';
const BODY = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const ACCESS_KEY = 'chave-de-acesso-do-motor';
const SECRET = 'segredo-do-armazenamento-do-motor';

function fakeS3(reject?: Error) {
  const send = vi.fn((command: unknown) =>
    reject === undefined ? Promise.resolve({ command }) : Promise.reject(reject),
  );
  return { client: { send } as unknown as S3Sender, send };
}

describe('uploadKey', () => {
  it('monta uploads/<site>/<uuid>.<ext>', () => {
    expect(uploadKey('exemplo-a', 'webp', ID)).toBe(`uploads/exemplo-a/${ID}.webp`);
  });

  it('gera um UUID novo a cada envio', () => {
    expect(uploadKey('exemplo-a', 'png')).toMatch(/^uploads\/exemplo-a\/[0-9a-f-]{36}\.png$/);
    expect(uploadKey('exemplo-a', 'png')).not.toBe(uploadKey('exemplo-a', 'png'));
  });
});

describe('s3UploadStore', () => {
  it('grava no bucket media-originals, com tamanho e Content-Type, e devolve a chave', async () => {
    const { client, send } = fakeS3();
    const key = await s3UploadStore(client, { newId: () => ID }).putUpload({
      site: 'exemplo-a',
      extension: 'jpg',
      body: BODY,
    });

    expect(key).toBe(`uploads/exemplo-a/${ID}.jpg`);
    expect(send).toHaveBeenCalledTimes(1);
    const command = send.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect((command as PutObjectCommand).input).toEqual({
      Bucket: 'media-originals',
      Key: key,
      Body: BODY,
      ContentLength: 4,
      ContentType: 'image/jpeg',
    });
  });

  it.each([
    ['site com barra', { site: 'exemplo-a/../originais', extension: 'jpg' }],
    ['site com ..', { site: '..', extension: 'jpg' }],
    ['site vazio', { site: '', extension: 'jpg' }],
    ['site fora do kebab-case', { site: 'Exemplo_A', extension: 'jpg' }],
    ['extensão fora da lista', { site: 'exemplo-a', extension: 'gif' }],
    ['extensão com caminho', { site: 'exemplo-a', extension: 'jpg/../../x' }],
  ])('recusa %s sem chamar o armazenamento', async (_, input) => {
    const { client, send } = fakeS3();
    const put = s3UploadStore(client).putUpload({
      ...(input as { site: string; extension: 'jpg' }),
      body: BODY,
    });
    await expect(put).rejects.toBeInstanceOf(UploadKeyError);
    expect(send).not.toHaveBeenCalled();
  });

  it('recusa o id que não é UUID sem chamar o armazenamento', async () => {
    const { client, send } = fakeS3();
    const put = s3UploadStore(client, { newId: () => '../originais' }).putUpload({
      site: 'exemplo-a',
      extension: 'png',
      body: BODY,
    });
    await expect(put).rejects.toBeInstanceOf(UploadKeyError);
    expect(send).not.toHaveBeenCalled();
  });

  it('a falha do S3 vira erro com o tipo e o status, sem a mensagem nem a credencial', async () => {
    const rejected = new S3ServiceException({
      name: 'InvalidAccessKeyId',
      $fault: 'client',
      $metadata: { httpStatusCode: 403 },
      message: `The AWS Access Key Id ${ACCESS_KEY} does not exist; secret ${SECRET}`,
    });
    const { client } = fakeS3(rejected);
    const error = await s3UploadStore(client)
      .putUpload({ site: 'exemplo-a', extension: 'png', body: BODY })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UploadStoreError);
    expect(error).toMatchObject({ errorName: 'InvalidAccessKeyId', status: 403 });
    expect((error as Error).cause).toBeUndefined();
    const visible = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ''}`;
    expect(visible).not.toContain(ACCESS_KEY);
    expect(visible).not.toContain(SECRET);
  });

  it('falha de rede sem status também vira UploadStoreError', async () => {
    const { client } = fakeS3(new TypeError('fetch failed'));
    await expect(
      s3UploadStore(client).putUpload({ site: 'exemplo-a', extension: 'png', body: BODY }),
    ).rejects.toMatchObject({
      name: 'UploadStoreError',
      errorName: 'TypeError',
      status: undefined,
    });
  });
});

describe('memoryUploadStore', () => {
  it('guarda os bytes pela mesma chave do S3 e recusa a mesma entrada inválida', async () => {
    const store = memoryUploadStore();
    const key = await store.putUpload({ site: 'exemplo-a', extension: 'avif', body: BODY });
    expect(key).toMatch(/^uploads\/exemplo-a\/[0-9a-f-]{36}\.avif$/);
    expect(store.objects.get(key)).toBe(BODY);
    await expect(
      store.putUpload({ site: '../x', extension: 'avif', body: BODY }),
    ).rejects.toBeInstanceOf(UploadKeyError);
    expect(store.objects.size).toBe(1);
  });

  it('failNext faz só o próximo envio falhar', async () => {
    const store = memoryUploadStore();
    store.failNext(new Error('fora do ar'));
    await expect(
      store.putUpload({ site: 'exemplo-a', extension: 'png', body: BODY }),
    ).rejects.toThrow('fora do ar');
    await expect(
      store.putUpload({ site: 'exemplo-a', extension: 'png', body: BODY }),
    ).resolves.toMatch(/^uploads\//);
  });
});
