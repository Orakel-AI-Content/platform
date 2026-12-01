// Resolve LLM_MODEL e LLM_RECIPE_MODELS nos modelos do AI SDK, uma vez no boot (bin/serve.ts).
// Mesmo formato do Backoffice: `fixture` ou `anthropic:<modelo>`. A chave só vem de quem chama; sem ela o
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

/** Modelos do motor: o padrão (LLM_MODEL) e o de cada receita, já resolvidos no boot. */
export type ModelSet = {
  default: ResolvedModel;
  /** O modelo do LLM_RECIPE_MODELS para a receita, ou o padrão quando ela não está no mapa. */
  forRecipe(recipeId: string): ResolvedModel;
};

/** Um modelo só para tudo: os testes e o motor sem LLM_RECIPE_MODELS. */
export function singleModel(model: ResolvedModel): ModelSet {
  return { default: model, forRecipe: () => model };
}

/**
 * Resolve o padrão e cada modelo do mapa de uma vez, para um modelo inválido derrubar o boot e
 * não a primeira chamada. O mesmo id é resolvido uma vez só.
 */
export function resolveModels(
  defaultId: string,
  recipeModels: Readonly<Record<string, string>>,
  apiKey?: string,
): ModelSet {
  const byId = new Map<string, ResolvedModel>();
  const resolve = (id: string): ResolvedModel => {
    let model = byId.get(id);
    if (model === undefined) {
      model = resolveModel(id, apiKey);
      byId.set(id, model);
    }
    return model;
  };
  const fallback = resolve(defaultId);
  const byRecipe = new Map(
    Object.entries(recipeModels).map(([recipeId, id]) => [recipeId, resolve(id)]),
  );
  return { default: fallback, forRecipe: (recipeId) => byRecipe.get(recipeId) ?? fallback };
}
