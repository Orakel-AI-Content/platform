// Rota interna de conteúdos do Backoffice, simulada para os testes de contrato (platform#1074):
// cria o conteúdo na primeira entrega de uma chave (201) e devolve o mesmo na repetição (200),
// como o `createForReview` com `deliveryKey`. Guarda cada chamada recebida.
import {
  createContentDeliverer,
  type DeliverContent,
  type DeliveredContent,
} from '../../src/backoffice/contents.ts';

export type ContentsCall = {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
  readonly body: { siteId: string; deliveryKey: string; content: DeliveredContent };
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
