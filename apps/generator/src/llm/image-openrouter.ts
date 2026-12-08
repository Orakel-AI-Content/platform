// Provedor de imagem do OpenRouter (platform#1273; ADR 0042 da raiz): o endpoint de imagens
// (`POST /api/v1/images`), chamado direto por `fetch`, com a OPENROUTER_API_KEY dos textos.
// Implementa a interface de image.ts e só gera: abrir e fechar a execução, o prazo e a escolha
// do custo ficam na chamada registrada (generate-image.ts). A chave só vem de quem chama e só vai
// no cabeçalho. Uma tentativa só, uma imagem por chamada, no tamanho padrão do modelo e na
// proporção do pedido (sem ela, a padrão do modelo). Fora o `generateImage` do AI SDK, que não
// expõe o custo que o OpenRouter informa (`usage.cost`).
import { z } from 'zod';
import { ImageProviderError, type GeneratedImage, type ResolvedImageModel } from './image.ts';

export const OPENROUTER_IMAGES_URL = 'https://openrouter.ai/api/v1/images';

/** Só o que o motor lê da resposta; o resto dela é ignorado. */
const ResponseSchema = z.object({
  data: z.array(z.object({ b64_json: z.string().min(1), media_type: z.string().min(1) })),
  usage: z.object({ cost: z.number().nonnegative().nullish() }).nullish(),
});

/** As imagens e o custo da resposta; `undefined` quando ela está fora do formato esperado. */
async function readResponse(
  response: Response,
): Promise<{ images: GeneratedImage[]; costUsd: number | undefined } | undefined> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return undefined;
  }
  const parsed = ResponseSchema.safeParse(body);
  if (!parsed.success) return undefined;
  const images = parsed.data.data
    .map((item) => ({
      bytes: new Uint8Array(Buffer.from(item.b64_json, 'base64')),
      mediaType: item.media_type,
    }))
    .filter((image) => image.bytes.length > 0);
  return { images, costUsd: parsed.data.usage?.cost ?? undefined };
}

/**
 * O modelo de imagem do OpenRouter já resolvido. `id` é o IMAGE_MODEL inteiro
 * (`openrouter:<fornecedor>/<modelo>`), o mesmo da tabela de preços; `model` é o identificador que
 * o OpenRouter espera, sem o prefixo.
 *
 * Status de erro (inclusive 402 e 403 de limite de crédito) e falha de rede sobem como
 * ImageProviderError, só com o status: o corpo da recusa nem é lido. Resposta sem imagem, ou fora
 * do formato esperado, vira `images: []`.
 */
export function openrouterImageModel(
  id: string,
  model: string,
  apiKey: string,
): ResolvedImageModel {
  return {
    id,
    provider: 'openrouter',
    generate: async ({ prompt, aspectRatio, abortSignal }) => {
      let response: Response;
      try {
        response = await fetch(OPENROUTER_IMAGES_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            prompt,
            n: 1,
            response_format: 'b64_json',
            ...(aspectRatio === undefined ? {} : { aspect_ratio: aspectRatio }),
          }),
          signal: abortSignal,
        });
      } catch {
        // Falha de rede, ou o prazo de quem chama (que a chamada registrada reconhece pelo sinal).
        throw new ImageProviderError();
      }
      if (!response.ok) throw new ImageProviderError(response.status);
      const read = await readResponse(response);
      if (read === undefined) return { images: [], modelId: id };
      return {
        images: read.images,
        modelId: id,
        ...(read.costUsd === undefined ? {} : { costUsd: read.costUsd }),
      };
    },
  };
}
