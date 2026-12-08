// Geração de imagem do motor (workspace#173, platform#1195): a interface do provedor, atrás da
// qual fica cada provedor de imagem, e a resolução do modelo. O provedor só gera; abrir e fechar a
// execução, o prazo e o custo ficam na chamada registrada (generate-image.ts). A chave só vem de
// quem chama; o motor não lê process fora do bin/. Provedores: `fixture` (image-fixture.ts),
// `google` (image-google.ts; ADR 0037 da raiz) e `openrouter` (image-openrouter.ts; ADR 0042).
//
// O boot (bin/serve.ts) resolve o IMAGE_MODEL uma vez: é o da instalação, e modelo inválido ou
// sem chave ali derruba a subida. Cada imagem, porém, pergunta ao `settingsImageModel` qual modelo
// usar: ele lê a escolha de imagem salva (generator.settings) a cada chamada, sem cache, e só cai
// no da instalação enquanto ninguém a salvou (platform#1275), no molde do `settingsModels` de texto
// (model.ts). O provedor em vigor sem chave lança `ImageProviderKeyMissingError`: a chamada
// registrada grava a execução como falha e responde o erro que nomeia o provedor, sem chamá-lo.
import type { ImageSettingsProvider } from '@orakel/generator-contract';
import type { SettingsStore } from '../settings.ts';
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

/** A variável do motor que guarda a chave de cada provedor de imagem (src/env.ts). */
export const IMAGE_PROVIDER_KEY_VARIABLES = {
  google: 'IMAGE_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
} as const satisfies Record<ImageSettingsProvider, string>;

/**
 * O provedor do modelo de imagem não tem chave no ambiente do motor. Leva o provedor e o id do
 * modelo, para a execução ficar registrada como falha; a mensagem cita o provedor e o nome da
 * variável, nunca um valor. À parte do `ProviderKeyMissingError` de texto: o Google só gera
 * imagem, e a chave dele é outra variável.
 */
export class ImageProviderKeyMissingError extends Error {
  override name = 'ImageProviderKeyMissingError';
  readonly provider: ImageSettingsProvider;
  /** Como em IMAGE_MODEL: o modelo que a geração usaria. */
  readonly modelId: string;

  constructor(provider: ImageSettingsProvider, modelId: string) {
    super(
      `O provedor de imagem ${provider} está sem chave no motor (${IMAGE_PROVIDER_KEY_VARIABLES[provider]})`,
    );
    this.provider = provider;
    this.modelId = modelId;
  }
}

const blank = (key: string | undefined): key is undefined => key === undefined || key === '';

/**
 * Resolve um modelo de imagem (`fixture`, `google:gemini-<modelo>` ou
 * `openrouter:<fornecedor>/<modelo>`). Modelo fora do suportado lança erro; provedor sem a chave
 * dele (IMAGE_API_KEY no Google, OPENROUTER_API_KEY no OpenRouter) lança
 * `ImageProviderKeyMissingError`. No boot, os dois derrubam a subida.
 */
export function resolveImageModel(id: string, keys: ImageProviderKeys = {}): ResolvedImageModel {
  if (id === 'fixture') return fixtureImageModel();
  const separator = id.indexOf(':');
  const provider = separator === -1 ? id : id.slice(0, separator);
  // O modelo é tudo depois do primeiro `:`: o do OpenRouter tem `/` e pode ter outro `:`.
  const model = separator === -1 ? '' : id.slice(separator + 1);
  if (provider === 'openrouter' && model.includes('/')) {
    if (blank(keys.openrouter)) throw new ImageProviderKeyMissingError('openrouter', id);
    return openrouterImageModel(id, model, keys.openrouter);
  }
  // Do Google, só os modelos Gemini de imagem: o pacote recusa os demais na primeira chamada.
  if (provider !== 'google' || !model.startsWith('gemini-')) {
    throw new Error(`Modelo de imagem não suportado: ${id}`);
  }
  if (blank(keys.google)) throw new ImageProviderKeyMissingError('google', id);
  return googleImageModel(id, model, keys.google);
}

/** Os modelos de imagem do motor: o da instalação e o em vigor, lido a cada imagem. */
export type ImageModelSource = {
  /** O da instalação (IMAGE_MODEL), resolvido no boot: o log da subida. */
  readonly installation: ResolvedImageModel;
  /** O modelo em vigor. Rejeita quando não dá para saber qual é, ou o provedor dele está sem chave. */
  current(): Promise<ResolvedImageModel>;
};

/** Um modelo só, sempre o mesmo: os testes. */
export function singleImageModel(model: ResolvedImageModel): ImageModelSource {
  return { installation: model, current: () => Promise.resolve(model) };
}

/** Falha ao saber o modelo de imagem em vigor; quem gera não chama o provedor. */
export const IMAGE_MODEL_UNAVAILABLE_MESSAGE =
  'Não foi possível ler a configuração do provedor de imagem';

/** Do id (`<provedor>:<modelo>`) ao modelo; o boot prende as chaves dos provedores nesta função. */
export type ResolveImageModelId = (id: string) => ResolvedImageModel;

/**
 * O modelo de imagem em vigor: a cada chamada lê a configuração salva e usa a escolha de imagem
 * dela (`ImageChoice.model`, já no formato do IMAGE_MODEL). Sem linha, ou com a linha salva sem
 * escolha de imagem, vale o da instalação.
 *
 * A linha é lida toda vez; só o modelo já criado é guardado por id, para não recriar o cliente do
 * provedor a cada imagem. Leitura que falha ou escolha que não resolve (provedor sem chave no
 * ambiente) rejeita, e quem gera não chama o provedor.
 */
export function settingsImageModel(
  store: Pick<SettingsStore, 'read'>,
  installation: ResolvedImageModel,
  resolve: ResolveImageModelId,
): ImageModelSource {
  const byId = new Map<string, ResolvedImageModel>();
  return {
    installation,
    async current() {
      const saved = await store.read();
      const id = saved?.image?.model;
      if (id === undefined) return installation;
      let model = byId.get(id);
      if (model === undefined) {
        model = resolve(id);
        byId.set(id, model);
      }
      return model;
    },
  };
}

/**
 * O modelo de imagem em vigor ou, quando o provedor dele está sem chave, o erro que diz qual:
 * quem gera o entrega ao `generateImageLogged`, que registra a execução como falha sem chamar o
 * provedor. Qualquer outra falha (configuração ilegível, modelo não suportado) rejeita.
 */
export async function imageModelOrMissingKey(
  source: ImageModelSource,
): Promise<ResolvedImageModel | ImageProviderKeyMissingError> {
  try {
    return await source.current();
  } catch (error) {
    if (error instanceof ImageProviderKeyMissingError) return error;
    throw error;
  }
}
