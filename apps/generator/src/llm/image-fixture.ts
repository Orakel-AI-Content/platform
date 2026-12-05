// Modo `fixture` da geração de imagem (platform#1195): sem rede e determinístico, como o fixture
// de texto (fixture.ts). Toda chamada devolve o mesmo PNG válido, de 1×1 pixel, para o CI e o
// ambiente local rodarem sem chave de provedor.
import type { ResolvedImageModel } from './image.ts';

/** Um PNG válido de 1×1 pixel, em base64; decodificado a cada chamada para ninguém alterá-lo. */
const FIXTURE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export const FIXTURE_IMAGE_MEDIA_TYPE = 'image/png';

/** Os bytes do PNG fixo. */
export function fixturePng(): Uint8Array {
  return new Uint8Array(Buffer.from(FIXTURE_PNG_BASE64, 'base64'));
}

export function fixtureImageModel(): ResolvedImageModel {
  return {
    id: 'fixture',
    provider: 'fixture',
    generate: () =>
      Promise.resolve({
        images: [{ bytes: fixturePng(), mediaType: FIXTURE_IMAGE_MEDIA_TYPE }],
        modelId: 'fixture',
      }),
  };
}
