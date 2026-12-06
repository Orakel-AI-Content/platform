import type { UploadStatus } from './UploadQueue.tsx';

// "Pedir outra imagem" (platform#1204): o que o campo de mídia do editor de conteúdo manda e
// recebe. Sem `'use client'`, para a Server Action importar os tipos. A action vem ligada ao
// site e ao conteúdo pela página; o estado do envio é o mesmo da fila de envio (`UploadQueue`).

/** O pedido: título e texto alternativo como estão no editor, e o comentário de quem pede. */
export type ImageRequestInput = { title: string; currentAlt: string; comment: string };

/** O motor gravou a imagem nova: a chave do envio a acompanhar e o texto alternativo dela. */
export type ImageRequestResult =
  { ok: true; uploadKey: string; alt: string } | { ok: false; message: string };

/** As actions do pedido, ligadas ao site e ao conteúdo pela página. */
export type ImageRequestActions = {
  request: (input: ImageRequestInput) => Promise<ImageRequestResult>;
  status: (keys: string[]) => Promise<UploadStatus[] | null>;
};
