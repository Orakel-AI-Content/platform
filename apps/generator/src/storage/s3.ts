// Envios do motor sobre o S3 (SeaweedFS no local, R2 em produção): só `PutObject`, no bucket
// `media-originals`, com a chave montada e conferida pelo uploads.ts antes da chamada. Mesmo
// molde de cliente do Backoffice (apps/backoffice/src/lib/s3.ts), que um app não importa.
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import type { Env } from '../env.ts';
import {
  MEDIA_ORIGINALS_BUCKET,
  UPLOAD_CONTENT_TYPES,
  UploadStoreError,
  uploadKey,
  type UploadStore,
} from './uploads.ts';

export type StorageEnv = Pick<Env, 'S3_ENDPOINT' | 'S3_ACCESS_KEY_ID' | 'S3_SECRET_ACCESS_KEY'>;

/** O que o envio usa do S3Client: só o envio de um comando. */
export type S3Sender = Pick<S3Client, 'send'>;

export function createS3Client(env: StorageEnv): S3Client {
  return new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: 'auto',
    forcePathStyle: true,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
  });
}

/** Status HTTP da resposta, quando o erro é do SDK. */
function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) return undefined;
  const metadata = (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata;
  return typeof metadata?.httpStatusCode === 'number' ? metadata.httpStatusCode : undefined;
}

export interface S3UploadStoreOptions {
  /** Outro bucket só no teste de contrato, que cria e apaga o próprio. */
  bucket?: string;
  newId?: () => string;
}

export function s3UploadStore(client: S3Sender, options: S3UploadStoreOptions = {}): UploadStore {
  const bucket = options.bucket ?? MEDIA_ORIGINALS_BUCKET;
  return {
    async putUpload({ site, extension, body }) {
      const key = uploadKey(site, extension, options.newId?.());
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentLength: body.byteLength,
            ContentType: UPLOAD_CONTENT_TYPES[extension],
          }),
        );
      } catch (error) {
        // Sem `cause` nem mensagem: o erro do S3 pode citar a chave de acesso (InvalidAccessKeyId).
        throw new UploadStoreError(error instanceof Error ? error.name : 'Error', statusOf(error));
      }
      return key;
    },
  };
}
