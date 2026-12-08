// Geração de imagem do motor (workspace#173, platform#1195): a interface do provedor, atrás da
// qual fica cada provedor de imagem, e a resolução do IMAGE_MODEL, uma vez no boot (bin/serve.ts),
// no molde do LLM_MODEL em model.ts. O provedor só gera; abrir e fechar a execução, o prazo e o
// custo ficam na chamada registrada (generate-image.ts). A chave só vem de quem chama; o motor
// não lê process fora do bin/. Provedores: `fixture` (image-fixture.ts), `google`
// (image-google.ts; ADR 0037 da raiz) e `openrouter` (image-openrouter.ts; ADR 0042 da raiz).
import { fixtureImageModel } from './image-fixture.ts';
import { googleImageModel } from './image-google.ts';
import { openrouterImageModel } from './image-openrouter.ts';

/** Uma imagem gerada: os bytes do arquivo e o tipo dele. */
export type GeneratedImage = {
  readonly bytes: Uint8Array;
  /** Tipo MIME do arquivo, como `image/png`. */
  readonly mediaType: string;
};

/**
 * As proporções que o motor sabe pedir (platform#1218): lista fechada, só com as que a ADR 0037
 * registra como aceitas pelo Gemini, todas também aceitas pelos modelos do OpenRouter (ADR 0042).
 * O tamanho não entra no pedido, então o preço por imagem é o
 * mesmo em qualquer uma.
 */
export const IMAGE_ASPECT_RATIOS = ['1:1', '3:2', '4:3', '16:9'] as const;

export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number];

/** O que quem pede a imagem pode escolher além do pedido em texto. */
export type ImageOptions = {
  /** Proporção da imagem; sem ela, a padrão do modelo. */
  readonly aspectRatio?: ImageAspectRatio | undefined;
};

export type ImageRequest = {
  /** O pedido de imagem, em texto. */
  readonly prompt: string;
  /** Proporção da imagem; sem ela, o provedor pede a padrão do modelo. */
  readonly aspectRatio?: ImageAspectRatio | undefined;
  /** Prazo da chamada; o provedor desiste quando ele aborta. */
  readonly abortSignal: AbortSignal;
};

export type ImageResponse = {
  /** As imagens geradas; vazia quando o provedor não devolveu nenhuma. */
  readonly images: readonly GeneratedImage[];
  /** O modelo que respondeu, no formato do IMAGE_MODEL (`fixture` ou `<provedor>:<modelo>`). */
  readonly modelId: string;
  /**
   * Dólares que o provedor informou ter cobrado pela chamada (o `usage.cost` do OpenRouter). Sem
   * ele, a chamada registrada usa o preço de tabela (pricing.ts).
   */
  readonly costUsd?: number | undefined;
};

/**
 * As chaves de imagem, uma por provedor: a do Google é a IMAGE_API_KEY; a do OpenRouter é a
 * OPENROUTER_API_KEY, a mesma dos textos (ADR 0042 da raiz).
 */
export type ImageProviderKeys = {
  readonly google?: string | undefined;
  readonly openrouter?: string | undefined;
};

/** Um modelo de imagem já resolvido: o id configurado, o provedor e a chamada a ele. */
export type ResolvedImageModel = {
  /** Como em IMAGE_MODEL; é por ele que a tabela de preços cobra. */
  readonly id: string;
  readonly provider: 'fixture' | 'google' | 'openrouter';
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

const blank = (key: string | undefined): key is undefined => key === undefined || key === '';

/**
 * Resolve o IMAGE_MODEL (`fixture`, `google:gemini-<modelo>` ou `openrouter:<fornecedor>/<modelo>`);
 * modelo fora do suportado, ou provedor sem a chave dele (IMAGE_API_KEY no Google,
 * OPENROUTER_API_KEY no OpenRouter), derruba o boot, não a primeira chamada.
 */
export function resolveImageModel(id: string, keys: ImageProviderKeys = {}): ResolvedImageModel {
  if (id === 'fixture') return fixtureImageModel();
  const separator = id.indexOf(':');
  const provider = separator === -1 ? id : id.slice(0, separator);
  // O modelo é tudo depois do primeiro `:`: o do OpenRouter tem `/` e pode ter outro `:`.
  const model = separator === -1 ? '' : id.slice(separator + 1);
  if (provider === 'openrouter' && model.includes('/')) {
    if (blank(keys.openrouter)) throw new Error(`Defina OPENROUTER_API_KEY para usar ${id}`);
    return openrouterImageModel(id, model, keys.openrouter);
  }
  // Do Google, só os modelos Gemini de imagem: o pacote recusa os demais na primeira chamada.
  if (provider !== 'google' || !model.startsWith('gemini-')) {
    throw new Error(`Modelo de imagem não suportado: ${id}`);
  }
  if (blank(keys.google)) throw new Error(`Defina IMAGE_API_KEY para usar ${id}`);
  return googleImageModel(id, model, keys.google);
}
