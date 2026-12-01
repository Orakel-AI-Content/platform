// Modo `fixture` (workspace#182, R4): o modelo simulado do AI SDK no lugar do provedor, sem
// rede e determinístico. Mesmo molde do fixture do Backoffice, copiado porque um app não
// importa o outro; aqui a resposta é texto, não um artigo.
import { MockLanguageModelV4 } from 'ai/test';

/** Tokens fixos de cada chamada do fixture, para o uso ser reproduzível nos testes. */
export const FIXTURE_USAGE = { inputTokens: 10, outputTokens: 20 } as const;

type Prompt = Parameters<MockLanguageModelV4['doGenerate']>[0]['prompt'];

function userText(prompt: Prompt): string {
  return prompt
    .flatMap((message) => (message.role === 'user' ? message.content : []))
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n');
}

/** O texto que o fixture devolve para um pedido. */
export function fixtureText(prompt: string): string {
  return `Resposta de teste do modo fixture para: ${prompt}`;
}

export function fixtureModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'fixture',
    modelId: 'fixture',
    doGenerate: ({ prompt }) =>
      Promise.resolve({
        content: [{ type: 'text', text: fixtureText(userText(prompt)) }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: {
            total: FIXTURE_USAGE.inputTokens,
            noCache: FIXTURE_USAGE.inputTokens,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: {
            total: FIXTURE_USAGE.outputTokens,
            text: FIXTURE_USAGE.outputTokens,
            reasoning: undefined,
          },
        },
        warnings: [],
      }),
  });
}
