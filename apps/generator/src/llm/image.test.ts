import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_IMAGE_MEDIA_TYPE, fixturePng } from './image-fixture.ts';
import {
  IMAGE_ASPECT_RATIOS,
  ImageProviderError,
  resolveImageModel,
  type ImageAspectRatio,
} from './image.ts';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Os chunks de um PNG: tipo e dados, conferindo que cada um cabe no arquivo. */
function chunks(bytes: Uint8Array): { type: string; data: Buffer }[] {
  const buffer = Buffer.from(bytes);
  const found: { type: string; data: Buffer }[] = [];
  let offset = PNG_SIGNATURE.length;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > buffer.length) throw new Error(`chunk ${type} passa do fim do arquivo`);
    found.push({ type, data: buffer.subarray(offset + 8, offset + 8 + length) });
    offset = end;
  }
  return found;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('modo fixture da geração de imagem', () => {
  it('devolve um PNG válido, sem nenhuma chamada de rede', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
    vi.stubGlobal('fetch', fetchSpy);

    const model = resolveImageModel('fixture');
    const response = await model.generate({
      prompt: 'Uma roseira podada no inverno',
      abortSignal: AbortSignal.timeout(1000),
    });

    expect(model).toMatchObject({ id: 'fixture', provider: 'fixture' });
    expect(response.modelId).toBe('fixture');
    expect(response.images).toHaveLength(1);
    const [image] = response.images;
    expect(image?.mediaType).toBe(FIXTURE_IMAGE_MEDIA_TYPE);
    expect([...(image?.bytes.subarray(0, 8) ?? [])]).toEqual(PNG_SIGNATURE);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('com proporção no pedido, devolve o mesmo PNG, sem erro', async () => {
    const model = resolveImageModel('fixture');
    const abortSignal = AbortSignal.timeout(1000);

    const plain = await model.generate({ prompt: 'Capa: horta em vasos', abortSignal });
    const wide = await model.generate({
      prompt: 'Capa: horta em vasos',
      aspectRatio: '16:9',
      abortSignal,
    });

    expect(wide.images).toHaveLength(1);
    expect(wide.images[0]?.mediaType).toBe(FIXTURE_IMAGE_MEDIA_TYPE);
    expect([...(wide.images[0]?.bytes ?? [])]).toEqual([...(plain.images[0]?.bytes ?? [])]);
  });

  it('o PNG tem cabeçalho, dados que descomprimem e fim', () => {
    const found = chunks(fixturePng());
    expect(found.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    const header = found[0]?.data;
    expect(header?.readUInt32BE(0)).toBe(1);
    expect(header?.readUInt32BE(4)).toBe(1);
    expect(() => inflateSync(found[1]?.data ?? Buffer.alloc(0))).not.toThrow();
  });

  it('cada chamada devolve bytes próprios: alterar um não muda o seguinte', () => {
    const first = fixturePng();
    first[0] = 0;
    expect(fixturePng()[0]).toBe(0x89);
  });
});

describe('proporções do pedido de imagem', () => {
  it('a lista do motor só tem as proporções que a ADR 0037 registra', () => {
    expect(IMAGE_ASPECT_RATIOS).toEqual(['1:1', '3:2', '4:3', '16:9']);
  });

  it('proporção fora da lista não compila', () => {
    // @ts-expect-error -- '21:9' não está em IMAGE_ASPECT_RATIOS: o tipo é fechado.
    const outside: ImageAspectRatio = '21:9';
    expect(IMAGE_ASPECT_RATIOS).not.toContain(outside);
  });
});

describe('resolveImageModel', () => {
  it('recusa modelo fora do suportado', () => {
    expect(() => resolveImageModel('google:imagen')).toThrow('Modelo de imagem não suportado');
  });
});

describe('ImageProviderError', () => {
  it('guarda o status, sem mensagem do provedor', () => {
    const error = new ImageProviderError(429);
    expect(error.statusCode).toBe(429);
    expect(error.message).toBe('O provedor de imagem recusou a chamada (429)');
  });
});
