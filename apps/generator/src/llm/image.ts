// Geração de imagem do motor (workspace#173, platform#1195): a interface do provedor, atrás da
// qual fica cada provedor de imagem, e a resolução do IMAGE_MODEL, uma vez no boot (bin/serve.ts),
// no molde do LLM_MODEL em model.ts. O provedor só gera; abrir e fechar a execução, o prazo e o
// custo ficam na chamada registrada (generate-image.ts). A chave só vem de quem chama; o motor
// não lê process fora do bin/. Provedores: `fixture` (image-fixture.ts) e `google`
// (image-google.ts; ADR 0037 da raiz).
import { fixtureImageModel } from './image-fixture.ts';
import { googleImageModel } from './image-google.ts';

/** Uma imagem gerada: os bytes do arquivo e o tipo dele. */
export type GeneratedImage = {
  readonly bytes: Uint8Array;
  /** Tipo MIME do arquivo, como `image/png`. */
  readonly mediaType: string;
};

export type ImageRequest = {
  /** O pedido de imagem, em texto. */
  readonly prompt: string;
  /** Prazo da chamada; o provedor desiste quando ele aborta. */
  readonly abortSignal: AbortSignal;
};

export type ImageResponse = {
  /** As imagens geradas; vazia quando o provedor não devolveu nenhuma. */
  readonly images: readonly GeneratedImage[];
  /** O modelo que respondeu, no formato do IMAGE_MODEL (`fixture` ou `<provedor>:<modelo>`). */
  readonly modelId: string;
};

/** Um modelo de imagem já resolvido: o id configurado, o provedor e a chamada a ele. */
export type ResolvedImageModel = {
  /** Como em IMAGE_MODEL; é por ele que a tabela de preços cobra. */
  readonly id: string;
  readonly provider: 'fixture' | 'google';
  /** Uma tentativa só; recusa do provedor sobe como ImageProviderError. */
  readonly generate: (request: ImageRequest) => Promise<ImageResponse>;
};

/**
 * Recusa do provedor (status de erro, cota, conteúdo bloqueado). Só o status sai daqui: a
 * mensagem do provedor nunca vai para log, resposta nem banco.
 */
export class ImageProviderError extends Error {
  override name = 'ImageProviderError';
  readonly statusCode: number | undefined;

  constructor(statusCode?: number) {
    super(
      `O provedor de imagem recusou a chamada (${statusCode === undefined ? 'sem status' : String(statusCode)})`,
    );
    this.statusCode = statusCode;
  }
}

/**
 * Resolve o IMAGE_MODEL (`fixture` ou `google:gemini-<modelo>`); modelo fora do suportado, ou provedor
 * sem a chave (IMAGE_API_KEY), derruba o boot, não a primeira chamada.
 */
export function resolveImageModel(id: string, apiKey?: string): ResolvedImageModel {
  if (id === 'fixture') return fixtureImageModel();
  const [provider, model] = id.split(':', 2);
  // Do Google, só os modelos Gemini de imagem: o pacote recusa os demais na primeira chamada.
  if (provider !== 'google' || model === undefined || !model.startsWith('gemini-')) {
    throw new Error(`Modelo de imagem não suportado: ${id}`);
  }
  if (apiKey === undefined || apiKey === '') {
    throw new Error(`Defina IMAGE_API_KEY para usar ${id}`);
  }
  return googleImageModel(id, model, apiKey);
}
