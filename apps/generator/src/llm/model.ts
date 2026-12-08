// Modelos de texto do motor, no formato do LLM_MODEL: `fixture` ou `anthropic:<modelo>`.
//
// O boot (bin/serve.ts) resolve LLM_MODEL e LLM_RECIPE_MODELS uma vez (resolveModels): é o que
// vale na instalação, e modelo inválido ali derruba a subida. Cada geração, porém, pergunta ao
// `settingsModels` qual modelo usar: ele lê a configuração do provedor de IA (generator.settings)
// a cada chamada, sem cache, e só cai no da instalação enquanto ninguém salvou. Assim a escolha
// salva vale na geração seguinte, sem reiniciar o motor (platform#1252).
//
// A chave só vem de quem chama; sem ela o provedor leria ANTHROPIC_API_KEY do processo, e o motor
// não lê process fora do bin/.
import { createAnthropic } from '@ai-sdk/anthropic';
import type { LanguageModel } from 'ai';
import type { SettingsStore } from '../settings.ts';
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

/**
 * Modelos do motor. `forRecipe` é assíncrono porque o modelo em vigor é lido a cada chamada
 * (`settingsModels`); quem gera resolve o modelo antes de abrir a execução.
 */
export type ModelSet = {
  /** O padrão da instalação (LLM_MODEL): a chamada de teste e o log da subida. */
  default: ResolvedModel;
  /** O modelo em vigor para a receita. Rejeita quando não dá para saber qual é. */
  forRecipe(recipeId: string): Promise<ResolvedModel>;
};

/** Um modelo só para tudo: os testes e a avaliação de receitas. */
export function singleModel(model: ResolvedModel): ModelSet {
  return { default: model, forRecipe: () => Promise.resolve(model) };
}

/**
 * Os modelos da instalação: resolve o padrão e cada modelo do mapa de uma vez, para um modelo
 * inválido derrubar o boot e não a primeira chamada. O mesmo id é resolvido uma vez só.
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
  return {
    default: fallback,
    forRecipe: (recipeId) => Promise.resolve(byRecipe.get(recipeId) ?? fallback),
  };
}

/** Falha ao saber o modelo em vigor; quem gera responde com ela, sem chamar o provedor. */
export const MODEL_UNAVAILABLE_MESSAGE = 'Não foi possível ler a configuração do provedor de IA';

/** Do id (`anthropic:<modelo>`) ao modelo; o boot prende a chave do provedor nesta função. */
export type ResolveModelId = (id: string) => ResolvedModel;

/**
 * Os modelos em vigor: a cada chamada lê a configuração salva e usa o modelo dela para a receita
 * (o do mapa salvo, senão o padrão salvo). A configuração salva substitui a da instalação por
 * inteiro: com linha salva, o LLM_RECIPE_MODELS não é consultado. Sem linha, vale a instalação.
 *
 * A linha é lida toda vez; só o modelo já criado é guardado por id, para não recriar o cliente do
 * provedor a cada geração. Leitura que falha ou modelo salvo que não resolve (provedor sem chave
 * no ambiente) rejeita, e quem gera não chama o provedor.
 */
export function settingsModels(
  store: Pick<SettingsStore, 'read'>,
  installation: ModelSet,
  resolve: ResolveModelId,
): ModelSet {
  const byId = new Map<string, ResolvedModel>();
  return {
    default: installation.default,
    async forRecipe(recipeId) {
      const saved = await store.read();
      if (saved === null) return installation.forRecipe(recipeId);
      const id = Object.hasOwn(saved.recipeModels, recipeId)
        ? (saved.recipeModels[recipeId] ?? saved.defaultModel)
        : saved.defaultModel;
      let model = byId.get(id);
      if (model === undefined) {
        model = resolve(id);
        byId.set(id, model);
      }
      return model;
    },
  };
}
