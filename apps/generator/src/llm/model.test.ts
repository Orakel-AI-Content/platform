import { describe, expect, it, vi } from 'vitest';
import type { SavedSettings } from '../settings.ts';
import { memorySettingsStore } from '../testing/memory-settings.ts';
import {
  resolveModel,
  resolveModels,
  settingsModels,
  singleModel,
  type ResolvedModel,
} from './model.ts';

describe('resolveModel', () => {
  it('fixture dispensa a chave', () => {
    const resolved = resolveModel('fixture');
    expect(resolved).toMatchObject({ id: 'fixture', provider: 'fixture' });
    expect(resolved.languageModel).toMatchObject({ provider: 'fixture', modelId: 'fixture' });
  });

  it('anthropic:<modelo> usa a chave recebida', () => {
    const resolved = resolveModel('anthropic:claude-haiku-5-5', 'chave-do-provedor');
    expect(resolved).toMatchObject({ id: 'anthropic:claude-haiku-5-5', provider: 'anthropic' });
    expect(resolved.languageModel).toMatchObject({ modelId: 'claude-haiku-5-5' });
  });

  it('anthropic sem chave falha sem cair no ANTHROPIC_API_KEY do processo', () => {
    expect(() => resolveModel('anthropic:claude-haiku-5-5')).toThrow(/LLM_API_KEY/);
    expect(() => resolveModel('anthropic:claude-haiku-5-5', '')).toThrow(/LLM_API_KEY/);
  });

  it.each(['openai:gpt-x', 'anthropic:', 'anthropic'])('recusa %s', (id) => {
    expect(() => resolveModel(id, 'chave')).toThrow(/não suportado/);
  });
});

describe('resolveModels', () => {
  const HAIKU = 'anthropic:claude-haiku-5-5';

  it('a receita do mapa usa o modelo dela; a que ele não cita, o padrão', async () => {
    const models = resolveModels('fixture', { example: HAIKU }, 'chave-do-provedor');
    expect(models.default.id).toBe('fixture');
    expect((await models.forRecipe('example')).id).toBe(HAIKU);
    expect((await models.forRecipe('outra')).id).toBe('fixture');
  });

  it('sem mapa, toda receita usa o padrão', async () => {
    const models = resolveModels(HAIKU, {}, 'chave-do-provedor');
    expect(await models.forRecipe('example')).toBe(models.default);
  });

  it('resolve uma vez o modelo repetido', async () => {
    const models = resolveModels(HAIKU, { example: HAIKU }, 'chave-do-provedor');
    expect(await models.forRecipe('example')).toBe(models.default);
  });

  it('modelo do mapa sem chave falha no boot, não na chamada', () => {
    expect(() => resolveModels('fixture', { example: HAIKU })).toThrow(/LLM_API_KEY/);
  });
});

describe('singleModel', () => {
  it('devolve o mesmo modelo para qualquer receita', async () => {
    const model = resolveModel('fixture');
    const models = singleModel(model);
    expect(models.default).toBe(model);
    expect(await models.forRecipe('example')).toBe(model);
  });
});

describe('settingsModels', () => {
  const HAIKU = 'anthropic:claude-haiku-5-5';
  const SONNET = 'anthropic:claude-sonnet-5-5';
  const OPUS = 'anthropic:claude-opus-5-5';
  const KEY = 'sk-ant-chave-que-nunca-pode-vazar';

  const saved = (changes: Partial<SavedSettings> = {}): SavedSettings => ({
    provider: 'anthropic',
    defaultModel: SONNET,
    recipeModels: {},
    savedBy: 'admin@orakel.test',
    savedAt: new Date('2026-12-08T12:00:00Z'),
    ...changes,
  });
  /** Resolve sem rede: o id pedido com o modelo de teste por baixo. */
  const resolve = vi.fn((id: string): ResolvedModel => ({
    ...resolveModel('fixture'),
    id,
    provider: 'anthropic',
  }));
  const installation = () => resolveModels('fixture', { example: 'fixture' });

  it('sem configuração salva, vale a instalação e nada é resolvido', async () => {
    resolve.mockClear();
    const base = resolveModels(HAIKU, { example: SONNET }, KEY);
    const models = settingsModels(memorySettingsStore(), base, resolve);

    expect((await models.forRecipe('example')).id).toBe(SONNET);
    expect((await models.forRecipe('outra')).id).toBe(HAIKU);
    expect(models.default).toBe(base.default);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('com configuração salva, a receita do mapa usa o modelo dela e as demais o padrão salvo', async () => {
    const store = memorySettingsStore(saved({ recipeModels: { example: OPUS } }));
    const models = settingsModels(store, installation(), resolve);

    expect((await models.forRecipe('example')).id).toBe(OPUS);
    expect((await models.forRecipe('outra')).id).toBe(SONNET);
  });

  it('a configuração salva substitui o mapa da instalação por inteiro', async () => {
    const base = resolveModels('fixture', { example: HAIKU }, KEY);
    const models = settingsModels(memorySettingsStore(saved()), base, resolve);

    expect((await models.forRecipe('example')).id).toBe(SONNET);
  });

  it('lê a configuração a cada chamada: a troca vale na seguinte', async () => {
    const store = memorySettingsStore();
    const read = vi.spyOn(store, 'read');
    const models = settingsModels(store, installation(), resolve);

    expect((await models.forRecipe('example')).id).toBe('fixture');
    await store.save(saved());
    expect((await models.forRecipe('example')).id).toBe(SONNET);
    await store.save(saved({ defaultModel: OPUS }));
    expect((await models.forRecipe('example')).id).toBe(OPUS);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('cria uma vez o modelo de cada id, sem deixar de ler a configuração', async () => {
    resolve.mockClear();
    const store = memorySettingsStore(saved());
    const read = vi.spyOn(store, 'read');
    const models = settingsModels(store, installation(), resolve);

    const first = await models.forRecipe('example');
    const second = await models.forRecipe('outra');

    expect(second).toBe(first);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('rejeita quando a configuração não pode ser lida', async () => {
    const store = { read: () => Promise.reject(new Error('banco fora')) };
    const models = settingsModels(store, installation(), resolve);

    await expect(models.forRecipe('example')).rejects.toThrow('banco fora');
  });

  it('rejeita o modelo salvo que não resolve', async () => {
    const models = settingsModels(memorySettingsStore(saved()), installation(), (id) =>
      resolveModel(id, undefined),
    );

    await expect(models.forRecipe('example')).rejects.toThrow(/LLM_API_KEY/);
  });
});
