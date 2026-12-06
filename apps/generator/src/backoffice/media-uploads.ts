// Guarda de imagem gerada (workspace#173, platform#1199): o motor grava o arquivo cru em
// `media-originals/uploads/<site>/` (UploadStore, ADR 0036), registra o envio no Backoffice pela
// rota interna (`POST /api/internal/v1/media-uploads`, platform#1198) e consulta o estado
// (`GET`, mesma rota) até a ingestão do worker do Backoffice deixar a mídia `pronta`, devolvendo
// o id dela. Os dois pedidos levam o GENERATOR_TOKEN (motor → Backoffice), só no cabeçalho.
//
// A gravação com o registro (`createImageUploader`) também serve sozinha: a rota de outra imagem
// (platform#1203) devolve a chave logo depois do registro, e quem acompanha o envio é o Backoffice.
//
// A chave registrada é a que o `putUpload` devolveu, nunca montada de novo. Envio recusado,
// registro recusado, Backoffice inacessível, falha do armazenamento ou estado que não sai de
// `processando` dentro do prazo viram StageError: quem decide seguir sem a imagem é a etapa. A
// mensagem leva o site, o status, o título do problema e os códigos das issues, nunca o token,
// a credencial do S3 nem a mensagem do `fetch`. O arquivo do envio recusado fica no armazenamento:
// o motor não apaga.
import { z } from 'zod';
import type { GeneratedImage } from '../llm/image.ts';
import { StageError } from '../pipelines/pipeline.ts';
import {
  UPLOAD_CONTENT_TYPES,
  UploadKeyError,
  UploadStoreError,
  type UploadExtension,
  type UploadStore,
} from '../storage/uploads.ts';

/** Rota interna de envios de mídia do motor. */
export const MEDIA_UPLOADS_PATH = '/api/internal/v1/media-uploads';

/** Prazo de cada pedido à rota interna (registro ou consulta). */
export const MEDIA_UPLOAD_REQUEST_TIMEOUT_MS = 30_000;

/** Intervalo entre as consultas do estado do envio. */
export const MEDIA_UPLOAD_POLL_INTERVAL_MS = 2_000;

/** Prazo para a mídia sair de `processando` depois do registro. */
export const MEDIA_UPLOAD_READY_TIMEOUT_MS = 180_000;

export type MediaUploadsTarget = {
  /** Backoffice na rede interna (BACKOFFICE_URL). */
  readonly baseUrl: string;
  /** GENERATOR_TOKEN: vai só no cabeçalho Authorization. */
  readonly token: string;
  readonly requestTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly readyTimeoutMs?: number;
  /** Só para os testes. */
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
};

/** Grava a imagem e registra o envio, sem esperar a ingestão; devolve a chave gravada. */
export type UploadImage = (siteId: string, image: GeneratedImage) => Promise<{ uploadKey: string }>;

/** Grava a imagem, registra o envio e devolve o id da mídia quando ela fica pronta. */
export type StoreImage = (siteId: string, image: GeneratedImage) => Promise<{ mediaId: number }>;

const EXTENSION_BY_TYPE = new Map<string, UploadExtension>(
  Object.entries(UPLOAD_CONTENT_TYPES).map(([extension, type]) => [
    type,
    extension as UploadExtension,
  ]),
);

const State = z.discriminatedUnion('status', [
  z.object({ status: z.literal('processando') }),
  z.object({ status: z.literal('pronta'), mediaId: z.number().int().positive() }),
  z.object({ status: z.literal('recusada'), reason: z.string() }),
]);

const Problem = z.object({
  title: z.string().optional(),
  issues: z.array(z.object({ code: z.string() })).optional(),
});

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Mensagem da resposta fora do esperado: status, título do problema e códigos das issues. */
async function refusal(label: string, response: Response): Promise<StageError> {
  const body: unknown = await response.json().catch(() => undefined);
  const problem = Problem.safeParse(body);
  const title = problem.success ? (problem.data.title ?? '') : '';
  const codes = problem.success
    ? [...new Set((problem.data.issues ?? []).map((issue) => issue.code))]
    : [];
  return new StageError(
    [
      `${label} recusado (${String(response.status)})`,
      title === '' ? '' : `: ${title}`,
      codes.length === 0 ? '' : ` [${codes.join(', ')}]`,
    ].join(''),
  );
}

type Call = (label: string, url: URL, json?: unknown) => Promise<Response>;

/** O pedido à rota interna, com o token no cabeçalho e o prazo do alvo. */
function createCall(target: MediaUploadsTarget): Call {
  const doFetch = target.fetch ?? fetch;
  const requestTimeoutMs = target.requestTimeoutMs ?? MEDIA_UPLOAD_REQUEST_TIMEOUT_MS;
  return async (label, url, json) => {
    try {
      return await doFetch(url, {
        method: json === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${target.token}`,
          ...(json === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch (error) {
      // A mensagem do fetch não entra: só o tipo do erro (prazo ou rede).
      const kind =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
          ? 'prazo'
          : 'rede';
      throw new StageError(`${label}: Backoffice inacessível (${kind})`);
    }
  };
}

/**
 * Grava a imagem no armazenamento e registra o envio no Backoffice; devolve a chave que o
 * `putUpload` gravou. As falhas saem como StageError, como na guarda completa.
 */
export function createImageUploader(store: UploadStore, target: MediaUploadsTarget): UploadImage {
  const call = createCall(target);
  return async (siteId, image) => {
    const extension = EXTENSION_BY_TYPE.get(image.mediaType);
    if (extension === undefined) {
      throw new StageError(
        `Imagem do site ${siteId}: tipo ${image.mediaType} fora dos aceitos (${Object.values(UPLOAD_CONTENT_TYPES).join(', ')})`,
      );
    }

    let uploadKey: string;
    try {
      uploadKey = await store.putUpload({ site: siteId, extension, body: image.bytes });
    } catch (error) {
      // As duas já saem sem a credencial nem a chave recebida; qualquer outro erro perde a
      // mensagem, que pode vir do SDK.
      const detail =
        error instanceof UploadStoreError || error instanceof UploadKeyError
          ? error.message
          : 'falha do armazenamento';
      throw new StageError(`Gravação da imagem do site ${siteId}: ${detail}`);
    }

    const register = `Registro do envio de mídia do site ${siteId}`;
    const registered = await call(register, new URL(MEDIA_UPLOADS_PATH, target.baseUrl), {
      siteId,
      uploadKey,
      originalName: uploadKey.slice(uploadKey.lastIndexOf('/') + 1),
    });
    if (registered.status !== 201 && registered.status !== 200) {
      throw await refusal(register, registered);
    }
    await registered.body?.cancel();
    return { uploadKey };
  };
}

export function createImageStore(store: UploadStore, target: MediaUploadsTarget): StoreImage {
  const call = createCall(target);
  const upload = createImageUploader(store, target);
  const sleep = target.sleep ?? defaultSleep;
  const now = target.now ?? Date.now;
  const pollIntervalMs = target.pollIntervalMs ?? MEDIA_UPLOAD_POLL_INTERVAL_MS;
  const readyTimeoutMs = target.readyTimeoutMs ?? MEDIA_UPLOAD_READY_TIMEOUT_MS;

  return async (siteId, image) => {
    const { uploadKey } = await upload(siteId, image);

    const consult = `Consulta do envio de mídia do site ${siteId}`;
    const stateUrl = new URL(MEDIA_UPLOADS_PATH, target.baseUrl);
    stateUrl.searchParams.set('siteId', siteId);
    stateUrl.searchParams.set('key', uploadKey);
    const deadline = now() + readyTimeoutMs;
    for (;;) {
      const response = await call(consult, stateUrl);
      if (response.status !== 200) throw await refusal(consult, response);
      const state = State.safeParse(await response.json().catch(() => undefined));
      if (!state.success) {
        throw new StageError(`${consult}: resposta 200 sem um estado conhecido`);
      }
      if (state.data.status === 'pronta') return { mediaId: state.data.mediaId };
      if (state.data.status === 'recusada') {
        throw new StageError(`Envio de mídia do site ${siteId} recusado: ${state.data.reason}`);
      }
      if (now() >= deadline) {
        throw new StageError(
          `Envio de mídia do site ${siteId}: prazo de ${String(readyTimeoutMs)} ms estourado em processamento`,
        );
      }
      await sleep(pollIntervalMs);
    }
  };
}
