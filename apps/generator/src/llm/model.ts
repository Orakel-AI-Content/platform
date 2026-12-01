// Resolve LLM_MODEL no modelo do AI SDK, uma vez no boot (bin/serve.ts). Mesmo formato do
// Backoffice: `fixture` ou `anthropic:<modelo>`. A chave só vem de quem chama; sem ela o
// provedor leria ANTHROPIC_API_KEY do processo, e o motor não lê process fora do bin/.
import { createAnthropic } from '@ai-sdk/anthropic';
import type { LanguageModel } from 'ai';
import { fixtureModel } from './fixture.ts';

export type ResolvedModel = {
  /** Como em LLM_MODEL. */
  id: string;
  /** `fixture` ou `anthropic`: prefixo do modelo devolvido na resposta. */
  provider: 'fixture' | 'anthropic';
  languageModel: LanguageModel;
};

export function resolveModel(id: string, apiKey?: string): ResolvedModel {
  if (id === 'fixture') return { id, provider: 'fixture', languageModel: fixtureModel() };
  const [provider, model] = id.split(':', 2);
  if (provider !== 'anthropic' || model === undefined || model === '') {
    throw new Error(`Modelo não suportado: ${id}`);
  }
  if (apiKey === undefined || apiKey === '') {
    throw new Error(`Defina LLM_API_KEY para usar ${id}`);
  }
  return { id, provider, languageModel: createAnthropic({ apiKey })(model) };
}
