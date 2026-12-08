import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SettingsToSave } from '../settings.ts';
import { memorySettingsStore } from '../testing/memory-settings.ts';
import { FIXTURE_IMAGE_MEDIA_TYPE, fixtureImageModel, fixturePng } from './image-fixture.ts';
import {
  IMAGE_ASPECT_RATIOS,
  ImageProviderError,
  ImageProviderKeyMissingError,
  imageModelOrMissingKey,
  resolveImageModel,
  settingsImageModel,
  type ImageAspectRatio,
  type ResolvedImageModel,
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

describe('ImageProviderKeyMissingError', () => {
  it('o resolveImageModel o lança com o provedor, o modelo e a variável, sem valor', () => {
    const id = 'openrouter:black-forest-labs/flux-3-1-image';
    let caught: unknown;
    try {
      resolveImageModel(id, { google: 'chave-do-google' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ImageProviderKeyMissingError);
    expect(caught).toMatchObject({ provider: 'openrouter', modelId: id });
    expect((caught as Error).message).toBe(
      'O provedor de imagem openrouter está sem chave no motor (OPENROUTER_API_KEY)',
    );
    expect((caught as Error).message).not.toContain('chave-do-google');
  });
});

describe('settingsImageModel', () => {
  const GEMINI = 'google:gemini-nano-banana-2.1';
  const FLUX = 'openrouter:black-forest-labs/flux-3-1-image';

  const saved = (image?: SettingsToSave['image']): SettingsToSave => ({
    provider: 'anthropic',
    defaultModel: 'anthropic:claude-sonnet-5-5',
    recipeModels: {},
    savedBy: 'admin@orakel.test',
    savedAt: new Date('2026-12-08T12:00:00Z'),
    ...(image === undefined ? {} : { image }),
  });
  /** Resolve sem rede: o id pedido com o modelo fixture por baixo. */
  const resolve = vi.fn((id: string): ResolvedImageModel => ({
    ...fixtureImageModel(),
    id,
    provider: 'openrouter',
  }));
  const installation = fixtureImageModel();

  it('sem configuração salva, vale a instalação e nada é resolvido', async () => {
    resolve.mockClear();
    const images = settingsImageModel(memorySettingsStore(), installation, resolve);

    expect(await images.current()).toBe(installation);
    expect(images.installation).toBe(installation);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('com a configuração de texto salva sem escolha de imagem, vale a instalação', async () => {
    resolve.mockClear();
    const images = settingsImageModel(memorySettingsStore(saved()), installation, resolve);

    expect(await images.current()).toBe(installation);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('lê a configuração a cada chamada: a troca vale na seguinte', async () => {
    const store = memorySettingsStore();
    const read = vi.spyOn(store, 'read');
    const images = settingsImageModel(store, installation, resolve);

    expect((await images.current()).id).toBe('fixture');
    await store.save(saved({ provider: 'openrouter', model: FLUX }));
    expect((await images.current()).id).toBe(FLUX);
    await store.save(saved({ provider: 'google', model: GEMINI }));
    expect((await images.current()).id).toBe(GEMINI);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('cria uma vez o modelo de cada id, sem deixar de ler a configuração', async () => {
    resolve.mockClear();
    const store = memorySettingsStore(saved({ provider: 'openrouter', model: FLUX }));
    const read = vi.spyOn(store, 'read');
    const images = settingsImageModel(store, installation, resolve);

    const first = await images.current();
    const second = await images.current();

    expect(second).toBe(first);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('com o provedor salvo sem chave, o imageModelOrMissingKey devolve o erro que o nomeia', async () => {
    const store = memorySettingsStore(saved({ provider: 'google', model: GEMINI }));
    const images = settingsImageModel(store, installation, (id) =>
      resolveImageModel(id, { openrouter: 'chave-do-openrouter' }),
    );

    const model = await imageModelOrMissingKey(images);

    expect(model).toBeInstanceOf(ImageProviderKeyMissingError);
    expect(model).toMatchObject({ provider: 'google', modelId: GEMINI });
  });

  it('configuração ilegível rejeita, no imageModelOrMissingKey também', async () => {
    const store = memorySettingsStore();
    vi.spyOn(store, 'read').mockRejectedValue(new Error('banco fora'));
    const images = settingsImageModel(store, installation, resolve);

    await expect(imageModelOrMissingKey(images)).rejects.toThrow('banco fora');
  });
});
