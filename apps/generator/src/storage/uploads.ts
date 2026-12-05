// Envios do motor ao armazenamento de mídia (ADR 0036 da raiz): o motor só grava arquivos novos
// em `media-originals/uploads/<site>/<uuid>.<ext>`, o mesmo lugar onde o Backoffice deixa um
// envio antes da ingestão (ADR 0012 do backoffice). Ler, listar e apagar não existem aqui.
//
// No R2 a credencial do motor alcança o bucket inteiro (o token se restringe por bucket, não por
// prefixo): a restrição a `uploads/` é esta. A chave é montada aqui, nunca recebida pronta, e
// conferida antes de qualquer chamada ao armazenamento.
import { randomUUID } from 'node:crypto';
import { SlugSchema } from '@orakel/content-model/v1';

/** Bucket dos originais e dos envios crus (ADR 0013 da raiz). */
export const MEDIA_ORIGINALS_BUCKET = 'media-originals';

/** Único prefixo em que o motor grava. */
export const UPLOADS_PREFIX = 'uploads/';

/** Extensões aceitas, as mesmas da ingestão do Backoffice, com o Content-Type de cada uma. */
export const UPLOAD_CONTENT_TYPES = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
} as const;

export type UploadExtension = keyof typeof UPLOAD_CONTENT_TYPES;

export type UploadInput = {
  /** Site dono da mídia (id em kebab-case, como o `SITE_ID`). */
  site: string;
  extension: UploadExtension;
  body: Uint8Array;
};

export interface UploadStore {
  /** Grava um envio novo e devolve a chave dele no bucket `media-originals`. */
  putUpload(input: UploadInput): Promise<string>;
}

/** Recusa da chave, antes de chamar o armazenamento. A mensagem não repete o valor recebido. */
export class UploadKeyError extends Error {
  override name = 'UploadKeyError';
}

/**
 * Falha do armazenamento ao gravar. Só o tipo do erro e o status HTTP: a mensagem e o corpo da
 * resposta do S3 podem citar a chave de acesso, e o erro original não vai junto (`cause`).
 */
export class UploadStoreError extends Error {
  override name = 'UploadStoreError';
  /** Tipo do erro do S3 (`AccessDenied`, `InvalidAccessKeyId`) ou do erro de rede. */
  readonly errorName: string;
  readonly status: number | undefined;
  constructor(errorName: string, status: number | undefined) {
    super(
      `O armazenamento recusou o envio (${errorName}${status === undefined ? '' : `, HTTP ${status}`})`,
    );
    this.errorName = errorName;
    this.status = status;
  }
}

const isExtension = (value: string): value is UploadExtension =>
  Object.hasOwn(UPLOAD_CONTENT_TYPES, value);

/** Chave do envio; recusa site, extensão ou id que a fariam sair de `uploads/<site>/`. */
export function uploadKey(site: string, extension: string, id: string = randomUUID()): string {
  if (!SlugSchema.safeParse(site).success) {
    throw new UploadKeyError('O site do envio precisa ser um id em kebab-case');
  }
  if (!isExtension(extension)) {
    throw new UploadKeyError(
      `A extensão do envio precisa ser uma de: ${Object.keys(UPLOAD_CONTENT_TYPES).join(', ')}`,
    );
  }
  if (!/^[0-9a-f-]{36}$/.test(id)) {
    throw new UploadKeyError('O id do envio precisa ser um UUID');
  }
  const key = `${UPLOADS_PREFIX}${site}/${id}.${extension}`;
  // Redundante com as regras acima, de propósito: nenhuma mudança nelas abre outro prefixo.
  if (!key.startsWith(`${UPLOADS_PREFIX}${site}/`) || key.includes('..')) {
    throw new UploadKeyError('A chave do envio sai do prefixo de envios');
  }
  return key;
}
