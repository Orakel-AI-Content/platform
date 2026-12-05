// Envios em memória, só para os testes unitários (pnpm test roda sem S3). Monta a chave pela
// mesma regra do S3 (uploadKey); o S3 de verdade é testado em
// test/contract/upload-store.contract.test.ts.
import { uploadKey, type UploadStore } from '../storage/uploads.ts';

export type MemoryUploadStore = UploadStore & {
  /** Chave → bytes gravados, no bucket `media-originals`. */
  readonly objects: Map<string, Uint8Array>;
  /** Faz o próximo envio falhar, como um armazenamento fora do ar. */
  failNext(error: Error): void;
};

export function memoryUploadStore(): MemoryUploadStore {
  const objects = new Map<string, Uint8Array>();
  let failure: Error | undefined;
  return {
    objects,
    failNext(error) {
      failure = error;
    },
    putUpload({ site, extension, body }) {
      // Assíncrono como o S3: a recusa da chave e a falha forçada chegam como rejeição.
      return Promise.resolve().then(() => {
        const key = uploadKey(site, extension);
        const error = failure;
        failure = undefined;
        if (error) throw error;
        objects.set(key, body);
        return key;
      });
    },
  };
}
