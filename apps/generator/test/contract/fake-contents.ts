// Rota interna de conteúdos do Backoffice, simulada para os testes de contrato (platform#1074):
// cria o conteúdo na primeira entrega de uma chave (201) e devolve o mesmo na repetição (200),
// como o `createForReview` com `deliveryKey`. Guarda cada chamada recebida, com a avaliação quando
// a entrega a leva (platform#1184).
import type { ArticleAssessment } from '@orakel/generator-contract';
import {
  createContentDeliverer,
  type DeliverContent,
  type DeliveredContent,
} from '../../src/backoffice/contents.ts';
import { createImageStore, type StoreImage } from '../../src/backoffice/media-uploads.ts';
import { createVersionDeliverer, type DeliverVersion } from '../../src/backoffice/versions.ts';
import { memoryUploadStore, type MemoryUploadStore } from '../../src/testing/memory-uploads.ts';

export type ContentsCall = {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
  readonly body: {
    siteId: string;
    deliveryKey: string;
    content: DeliveredContent;
    assessment?: ArticleAssessment;
  };
};

export type FakeContents = {
  readonly deliverContent: DeliverContent;
  /** Chamadas recebidas, em ordem. */
  readonly calls: ContentsCall[];
  /** Conteúdos criados, pela chave `<site>/<chave de entrega>`. */
  readonly created: Map<string, number>;
};

export function fakeContents(
  baseUrl: string,
  token: string,
  reply?: (call: ContentsCall) => Response | undefined,
): FakeContents {
  const calls: ContentsCall[] = [];
  const created = new Map<string, number>();
  let nextId = 100;
  const deliverContent = createContentDeliverer({
    baseUrl,
    token,
    fetch: (input, init) => {
      const call: ContentsCall = {
        method: init?.method ?? 'GET',
        url: input instanceof URL ? input.href : typeof input === 'string' ? input : input.url,
        authorization: new Headers(init?.headers).get('authorization'),
        body: JSON.parse(init?.body as string) as ContentsCall['body'],
      };
      calls.push(call);
      const custom = reply?.(call);
      if (custom !== undefined) return Promise.resolve(custom);
      const key = `${call.body.siteId}/${call.body.deliveryKey}`;
      const existing = created.get(key);
      if (existing !== undefined)
        return Promise.resolve(Response.json({ id: existing, version: 1 }));
      nextId += 1;
      created.set(key, nextId);
      return Promise.resolve(Response.json({ id: nextId, version: 1 }, { status: 201 }));
    },
  });
  return { deliverContent, calls, created };
}

// Rota interna de versões do Backoffice, simulada (platform#1189): grava a versão seguinte de um
// conteúdo (201, com o id dele e a versão nova) quando a `baseVersion` ainda é a mais recente que a
// rota conhece dele, e recusa com 409 quando não é — inclusive a repetição da mesma entrega, como
// o `correctForReview`, que não tem chave de entrega. Guarda cada chamada recebida.
export type VersionsCall = {
  readonly method: string;
  readonly url: URL;
  readonly authorization: string | null;
  readonly body: {
    siteId: string;
    baseVersion: number;
    content: DeliveredContent;
    assessment: unknown;
  };
};

export type FakeVersions = {
  readonly deliverVersion: DeliverVersion;
  /** Chamadas recebidas, em ordem. */
  readonly calls: VersionsCall[];
  /** Versão mais recente de cada conteúdo, pela chave `<site>/<id do conteúdo>`. */
  readonly latest: Map<string, number>;
};

export function fakeVersions(
  baseUrl: string,
  token: string,
  reply?: (call: VersionsCall) => Response | undefined,
): FakeVersions {
  const calls: VersionsCall[] = [];
  const latest = new Map<string, number>();
  const deliverVersion = createVersionDeliverer({
    baseUrl,
    token,
    fetch: (input, init) => {
      const call: VersionsCall = {
        method: init?.method ?? 'GET',
        url: new URL(
          input instanceof URL ? input.href : typeof input === 'string' ? input : input.url,
        ),
        authorization: new Headers(init?.headers).get('authorization'),
        body: JSON.parse(init?.body as string) as VersionsCall['body'],
      };
      calls.push(call);
      const custom = reply?.(call);
      if (custom !== undefined) return Promise.resolve(custom);
      const contentId = Number(/\/contents\/(\d+)\/versions$/.exec(call.url.pathname)?.[1]);
      const key = `${call.body.siteId}/${String(contentId)}`;
      if ((latest.get(key) ?? call.body.baseVersion) !== call.body.baseVersion) {
        return Promise.resolve(
          Response.json(
            {
              title: 'Versão-base desatualizada',
              issues: [{ code: 'content.base_outdated', message: 'x', path: ['baseVersion'] }],
            },
            { status: 409 },
          ),
        );
      }
      const version = call.body.baseVersion + 1;
      latest.set(key, version);
      return Promise.resolve(Response.json({ id: contentId, version }, { status: 201 }));
    },
  });
  return { deliverVersion, calls, latest };
}

// Rotas internas de envio de mídia do Backoffice, simuladas (platform#1198/#1199): o registro
// responde 201 na primeira vez de uma chave e 200 na repetição, e só aceita chave já gravada no
// armazenamento (como o `registerUpload`, que confere o objeto); a consulta responde
// `processando` nas primeiras `processingPolls` vezes e depois o estado final do envio.
export type MediaUploadCall = {
  readonly method: string;
  readonly url: URL;
  readonly authorization: string | null;
  readonly body: { siteId: string; uploadKey: string; originalName: string } | undefined;
};

export type MediaUploadOutcome =
  | { readonly status: 'pronta'; readonly mediaId: number }
  | { readonly status: 'recusada'; readonly reason: string }
  | { readonly status: 'processando' };

export type FakeMediaUploads = {
  readonly storeImage: StoreImage;
  readonly store: MemoryUploadStore;
  /** Chamadas recebidas, em ordem. */
  readonly calls: MediaUploadCall[];
  /** Envios registrados, pela chave. */
  readonly registered: Map<string, { siteId: string; polls: number }>;
};

export function fakeMediaUploads(
  baseUrl: string,
  token: string,
  options: {
    outcome?: (uploadKey: string) => MediaUploadOutcome;
    processingPolls?: number;
    readyTimeoutMs?: number;
    /** Token que o Backoffice simulado aceita; por padrão, o mesmo que o motor manda. */
    acceptedToken?: string;
  } = {},
): FakeMediaUploads {
  const store = memoryUploadStore();
  const calls: MediaUploadCall[] = [];
  const registered = new Map<string, { siteId: string; polls: number }>();
  let nextMediaId = 500;
  const outcomes = new Map<string, MediaUploadOutcome>();
  const outcomeOf = (key: string): MediaUploadOutcome => {
    let outcome = outcomes.get(key);
    if (outcome === undefined) {
      nextMediaId += 1;
      outcome = options.outcome?.(key) ?? { status: 'pronta', mediaId: nextMediaId };
      outcomes.set(key, outcome);
    }
    return outcome;
  };
  let clock = 0;
  const storeImage = createImageStore(store, {
    baseUrl,
    token,
    pollIntervalMs: 1_000,
    readyTimeoutMs: options.readyTimeoutMs ?? 10_000,
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    fetch: (input, init) => {
      const method = init?.method ?? 'GET';
      const call: MediaUploadCall = {
        method,
        url: new URL(
          input instanceof URL ? input.href : typeof input === 'string' ? input : input.url,
        ),
        authorization: new Headers(init?.headers).get('authorization'),
        body:
          init?.body === undefined
            ? undefined
            : (JSON.parse(init.body as string) as MediaUploadCall['body']),
      };
      calls.push(call);
      if (call.authorization !== `Bearer ${options.acceptedToken ?? token}`) {
        return Promise.resolve(
          Response.json({ title: 'Token do gerador inválido' }, { status: 401 }),
        );
      }
      if (method === 'POST') {
        const body = call.body;
        if (body === undefined || !store.objects.has(body.uploadKey)) {
          return Promise.resolve(
            Response.json(
              { title: 'Envio recusado', issues: [{ code: 'media.upload_not_found' }] },
              { status: 422 },
            ),
          );
        }
        const existing = registered.get(body.uploadKey);
        if (existing === undefined)
          registered.set(body.uploadKey, { siteId: body.siteId, polls: 0 });
        return Promise.resolve(
          Response.json(
            { uploadKey: body.uploadKey, status: 'processando' },
            { status: existing === undefined ? 201 : 200 },
          ),
        );
      }
      const key = call.url.searchParams.get('key') ?? '';
      const upload = registered.get(key);
      if (upload === undefined || upload.siteId !== call.url.searchParams.get('siteId')) {
        return Promise.resolve(Response.json({ title: 'Envio não encontrado' }, { status: 404 }));
      }
      upload.polls += 1;
      const state =
        upload.polls <= (options.processingPolls ?? 1)
          ? { status: 'processando' as const }
          : outcomeOf(key);
      return Promise.resolve(Response.json({ uploadKey: key, ...state }));
    },
  });
  return { storeImage, store, calls, registered };
}
