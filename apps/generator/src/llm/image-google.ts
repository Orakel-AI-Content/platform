// Provedor de imagem do Google (platform#1196; ADR 0037 da raiz): a API do Gemini, pelo
// `@ai-sdk/google`, com chave do Google AI Studio. Implementa a interface de image.ts e só gera:
// abrir e fechar a execução, o prazo e o custo ficam na chamada registrada (generate-image.ts).
// A chave só vem de quem chama; sem ela o pacote leria GOOGLE_GENERATIVE_AI_API_KEY do processo,
// e o motor não lê process fora do bin/. Uma tentativa só (`maxRetries: 0`), uma imagem por
// chamada, no tamanho padrão do modelo e na proporção do pedido (sem ela, a padrão do modelo).
import { createGoogle } from '@ai-sdk/google';
import { generateImage, NoImageGeneratedError, type ImageModel } from 'ai';
import type { ResolvedImageModel } from './image.ts';

/**
 * O modelo de imagem do Google já resolvido. `id` é o IMAGE_MODEL inteiro (`google:gemini-…`), o
 * mesmo da tabela de preços; `model` é o modelo do AI SDK, que os testes trocam por um simulado.
 *
 * Recusa por HTTP sobe como APICallError, que a chamada registrada reduz ao status. Resposta sem
 * imagem (inclusive pedido barrado pelo filtro de conteúdo) vira `images: []`, sem a mensagem nem
 * o motivo do provedor.
 */
export function googleImageModelFrom(id: string, model: ImageModel): ResolvedImageModel {
  return {
    id,
    provider: 'google',
    generate: async ({ prompt, aspectRatio, abortSignal }) => {
      try {
        const result = await generateImage({
          model,
          prompt,
          n: 1,
          maxRetries: 0,
          abortSignal,
          ...(aspectRatio === undefined ? {} : { aspectRatio }),
        });
        return {
          images: result.images.map((file) => ({
            bytes: file.uint8Array,
            mediaType: file.mediaType,
          })),
          modelId: id,
        };
      } catch (error) {
        if (NoImageGeneratedError.isInstance(error)) return { images: [], modelId: id };
        throw error;
      }
    },
  };
}

/** O modelo `model` da API do Gemini, com a chave dada; `id` é o IMAGE_MODEL inteiro. */
export function googleImageModel(id: string, model: string, apiKey: string): ResolvedImageModel {
  return googleImageModelFrom(id, createGoogle({ apiKey }).image(model));
}
