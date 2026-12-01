import { describe, expect, it } from 'vitest';
import { resolveModel, resolveModels, singleModel } from './model.ts';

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

  it('a receita do mapa usa o modelo dela; a que ele não cita, o padrão', () => {
    const models = resolveModels('fixture', { example: HAIKU }, 'chave-do-provedor');
    expect(models.default.id).toBe('fixture');
    expect(models.forRecipe('example').id).toBe(HAIKU);
    expect(models.forRecipe('outra').id).toBe('fixture');
  });

  it('sem mapa, toda receita usa o padrão', () => {
    const models = resolveModels(HAIKU, {}, 'chave-do-provedor');
    expect(models.forRecipe('example')).toBe(models.default);
  });

  it('resolve uma vez o modelo repetido', () => {
    const models = resolveModels(HAIKU, { example: HAIKU }, 'chave-do-provedor');
    expect(models.forRecipe('example')).toBe(models.default);
  });

  it('modelo do mapa sem chave falha no boot, não na chamada', () => {
    expect(() => resolveModels('fixture', { example: HAIKU })).toThrow(/LLM_API_KEY/);
  });
});

describe('singleModel', () => {
  it('devolve o mesmo modelo para qualquer receita', () => {
    const model = resolveModel('fixture');
    const models = singleModel(model);
    expect(models.default).toBe(model);
    expect(models.forRecipe('example')).toBe(model);
  });
});
