import { NoSuchBucket, S3ServiceException, type S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';

import { StoreAccessDenied } from '../domain/media/store.ts';
import { s3ObjectStore } from './s3.ts';

// A tradução dos erros do SDK no adaptador; o protocolo de verdade fica no contrato
// (test/contract/object-store.contract.test.ts), contra o SeaweedFS, que não recusa por permissão.

/** Cliente cujo `send` sempre rejeita com o erro dado. */
const failing = (error: Error) => ({ send: () => Promise.reject(error) }) as unknown as S3Client;

const accessDenied = () =>
  new S3ServiceException({
    name: 'AccessDenied',
    $fault: 'client',
    $metadata: { httpStatusCode: 403 },
    message: 'Access Denied',
  });

describe('s3ObjectStore', () => {
  it('list: recusa por permissão vira StoreAccessDenied com o bucket', async () => {
    const error = await s3ObjectStore(failing(accessDenied()))
      .list('media-exemplo-a')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StoreAccessDenied);
    expect(error).toMatchObject({ bucket: 'media-exemplo-a' });
  });

  it('deleteMany: recusa por permissão vira StoreAccessDenied com o bucket', async () => {
    const error = await s3ObjectStore(failing(accessDenied()))
      .deleteMany('media-exemplo-a', ['img/a.webp'])
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StoreAccessDenied);
    expect(error).toMatchObject({ bucket: 'media-exemplo-a' });
  });

  it('list: bucket inexistente continua vazio', async () => {
    const missing = new NoSuchBucket({ $metadata: {}, message: 'NoSuchBucket' });

    expect(await s3ObjectStore(failing(missing)).list('media-exemplo-a')).toEqual([]);
  });

  it('list: outro erro passa como veio', async () => {
    const other = new Error('S3 fora do ar');

    await expect(s3ObjectStore(failing(other)).list('media-exemplo-a')).rejects.toBe(other);
  });
});
