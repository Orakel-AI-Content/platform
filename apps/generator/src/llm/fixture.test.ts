import { generateText } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_USAGE, fixtureModel, fixtureText } from './fixture.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fixtureModel', () => {
  it('responde texto e uso fixos sem nenhuma chamada de rede', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('rede bloqueada no teste')));
    vi.stubGlobal('fetch', fetchSpy);

    const result = await generateText({ model: fixtureModel(), prompt: 'diga oi' });

    expect(result.text).toBe(fixtureText('diga oi'));
    expect(result.usage.inputTokens).toBe(FIXTURE_USAGE.inputTokens);
    expect(result.usage.outputTokens).toBe(FIXTURE_USAGE.outputTokens);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
