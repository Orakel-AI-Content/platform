import { randomUUID } from 'node:crypto';

import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  type S3Client,
} from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createS3Client, s3UploadStore } from '../../src/storage/s3.ts';
import { UploadKeyError } from '../../src/storage/uploads.ts';

// Envio do motor contra um S3 de verdade (SeaweedFS: o do `local:up` ou o do job de contrato no
// CI), num bucket criado e apagado pelo próprio teste. Criar, ler e apagar usam a credencial do
// teste; o motor, em produção, só grava.

let client: S3Client;
const bucket = `contrato-motor-${randomUUID()}`;
const created: string[] = [];

function s3Env() {
  const { S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
  if (!S3_ENDPOINT || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
    throw new Error('Defina S3_ENDPOINT, S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY (SeaweedFS)');
  }
  return { S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY };
}

beforeAll(async () => {
  client = createS3Client(s3Env());
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
});

afterAll(async () => {
  for (const key of created)
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  await client.send(new DeleteBucketCommand({ Bucket: bucket }));
  client.destroy();
});

describe('s3UploadStore contra o S3', () => {
  it('grava o envio em uploads/<site>/ com os bytes e o Content-Type', async () => {
    const body = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const key = await s3UploadStore(client, { bucket }).putUpload({
      site: 'exemplo-a',
      extension: 'png',
      body,
    });
    created.push(key);

    expect(key).toMatch(/^uploads\/exemplo-a\/[0-9a-f-]{36}\.png$/);
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    expect(object.ContentType).toBe('image/png');
    expect(await object.Body?.transformToByteArray()).toEqual(body);
  });

  it('a chave fora do prefixo é recusada e nada é gravado', async () => {
    const store = s3UploadStore(client, { bucket });
    await expect(
      store.putUpload({ site: '../originais', extension: 'png', body: new Uint8Array([1]) }),
    ).rejects.toBeInstanceOf(UploadKeyError);
    const listed = await client.send(new ListObjectsV2Command({ Bucket: bucket }));
    expect((listed.Contents ?? []).map((object) => object.Key)).toEqual(created);
  });
});
