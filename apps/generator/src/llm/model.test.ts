import { describe, expect, it } from 'vitest';
import { resolveModel } from './model.ts';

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
