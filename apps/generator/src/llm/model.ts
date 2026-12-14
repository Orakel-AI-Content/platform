// Modelos de texto do motor, no formato do LLM_MODEL: `fixture`, `anthropic:<modelo>` ou
// `openai:<modelo>` ou `openrouter:<fornecedor>/<modelo>` (workspace#201). O id é separado no
// primeiro `:`: o modelo do OpenRouter tem `/` e pode ter um segundo `:`
// (`fornecedor/modelo:variante`), e vai inteiro ao provedor.
//
// O boot (bin/serve.ts) resolve LLM_MODEL e LLM_RECIPE_MODELS uma vez (resolveModels): é o que
// vale na instalação, e modelo inválido ali derruba a subida. Cada geração, porém, pergunta ao
// `settingsModels` qual modelo usar: ele lê a configuração do provedor de IA (generator.settings)
// a cada chamada, sem cache, e só cai no da instalação enquanto ninguém salvou. Assim a escolha
// salva vale na geração seguinte, sem reiniciar o motor (platform#1252).
//
// As chaves só vêm de quem chama, uma por provedor (`ProviderKeys`); sem elas o provedor leria
// ANTHROPIC_API_KEY do processo, e o motor não lê process fora do bin/. O provedor do modelo sem
// chave lança `ProviderKeyMissingError`: quem gera registra a execução como falha e responde o
// erro que nomeia o provedor, sem chamar ninguém (platform#1256).
//
// OpenAI (platform#1258): pelo `@ai-sdk/openai`, na API Responses, que é a padrão do pacote. A
// saída estruturada vai sem o modo estrito (`strictJsonSchema: false`): o modo estrito recusa
// schema com campo opcional, e as receitas têm campos opcionais e não mudam por provedor. O
// formato continua conferido aqui, pelo schema da receita, como em todo provedor. A opção fica
// presa ao modelo, para a chamada (recipes/generate.ts) ser a mesma para todos.
//
// OpenRouter (platform#1271): o modelo é criado com `usage: { include: true }`, que pede o custo da
// chamada na resposta (a biblioteca só o pede assim), e traz o leitor desse custo
// (`reportedCostUsd`). É o único provedor com custo informado; os demais seguem pela tabela. A
// saída estruturada vai sem o modo estrito (`structuredOutputs: { strict: false }`), como na
// OpenAI e pelo mesmo motivo: a biblioteca o liga por padrão, e o provedor recusa com 400 o
// schema com campo opcional (platform#1300).
// O schema da saída estruturada vai no subconjunto que a Anthropic aceita, para onde o OpenRouter
// encaminha os modelos Claude (`forAnthropicGrammar`): `anyOf` no lugar de `oneOf` (platform#1302),
// sem as restrições de tamanho e de número (`minLength`, `maxItems`, `minimum`…; `minItems` só 0
// ou 1) e com `additionalProperties: false` em todo objeto. O schema da receita não muda, e é ele
// que confere a saída. Schema raso é o que evita a recusa por tamanho da gramática ("The compiled
// grammar is too large"): isso é das receitas (recipes/rich-markdown.ts), não daqui.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { SettingsProviderSchema, type SettingsProvider } from '@orakel/generator-contract';
import { defaultSettingsMiddleware, wrapLanguageModel, type LanguageModel } from 'ai';
import type { SettingsStore } from '../settings.ts';
import { fixtureModel } from './fixture.ts';

export type ResolvedModel = {
  /** Como em LLM_MODEL. */
  id: string;
  /** `fixture` ou o provedor do modelo: prefixo do modelo devolvido na resposta. */
  provider: 'fixture' | 'anthropic' | 'openai' | 'openrouter';
  languageModel: LanguageModel;
  /**
   * O custo em dólares que o provedor informou na chamada, somado sobre os passos; `null` quando
   * não informou. Só o OpenRouter tem: sem o leitor, o custo sai da tabela de preços (pricing.ts).
   */
  reportedCostUsd?: (steps: readonly CostStep[]) => number | null;
};

/** Passo do AI SDK, só com o que o leitor do custo informado usa. */
export type CostStep = {
  readonly providerMetadata?: Readonly<Record<string, unknown>> | undefined;
};

/** A chave de cada provedor de texto, como veio do ambiente; ausente ou vazia é "sem chave". */
export type ProviderKeys = Readonly<Partial<Record<SettingsProvider, string | undefined>>>;

/** A variável do motor que guarda a chave de cada provedor (src/env.ts). */
export const PROVIDER_KEY_VARIABLES = {
  anthropic: 'LLM_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
} as const satisfies Record<SettingsProvider, string>;

/**
 * O provedor do modelo não tem chave no ambiente do motor. Leva o provedor e o id do modelo, para
 * a execução ficar registrada como falha; a mensagem cita o provedor e o nome da variável, nunca
 * um valor.
 */
export class ProviderKeyMissingError extends Error {
  override name = 'ProviderKeyMissingError';
  readonly provider: SettingsProvider;
  /** Como em LLM_MODEL: o modelo que a geração usaria. */
  readonly modelId: string;

  constructor(provider: SettingsProvider, modelId: string) {
    super(`O provedor ${provider} está sem chave no motor (${PROVIDER_KEY_VARIABLES[provider]})`);
    this.provider = provider;
    this.modelId = modelId;
  }
}

/**
 * Do id ao modelo, com a chave do provedor dele. A chave é conferida antes da implementação: o
 * provedor do contrato sem chave lança `ProviderKeyMissingError`, mesmo o que o motor ainda não
 * sabe chamar; com chave e sem implementação, o modelo é "não suportado".
 */
export function resolveModel(id: string, keys: ProviderKeys = {}): ResolvedModel {
  if (id === 'fixture') return { id, provider: 'fixture', languageModel: fixtureModel() };
  // No primeiro `:` só: o resto é o modelo, como o provedor o chama.
  const separator = id.indexOf(':');
  const parsed = SettingsProviderSchema.safeParse(separator === -1 ? id : id.slice(0, separator));
  const model = separator === -1 ? '' : id.slice(separator + 1);
  if (!parsed.success || model === '') throw new Error(`Modelo não suportado: ${id}`);
  const provider = parsed.data;
  const apiKey = keys[provider];
  if (apiKey === undefined || apiKey === '') throw new ProviderKeyMissingError(provider, id);
  switch (provider) {
    case 'anthropic':
      return { id, provider, languageModel: createAnthropic({ apiKey })(model) };
    case 'openai':
      return { id, provider, languageModel: openaiModel(model, apiKey) };
    case 'openrouter':
      return {
        id,
        provider,
        languageModel: openrouterModel(model, apiKey),
        reportedCostUsd: openrouterReportedCostUsd,
      };
  }
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

/**
 * A soma do `usage.cost` que o OpenRouter informa em cada passo (`providerMetadata.openrouter`).
 * Tudo ou nada: um passo sem o valor, ou com valor que não é número finito e não negativo, deixa a
 * chamada inteira sem custo informado, porque a soma parcial subestimaria. Zero é valor.
 */
export function openrouterReportedCostUsd(steps: readonly CostStep[]): number | null {
  if (steps.length === 0) return null;
  let total = 0;
  for (const step of steps) {
    const cost = record(record(step.providerMetadata?.['openrouter'])?.['usage'])?.['cost'];
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) return null;
    total += cost;
  }
  return total;
}

/** O modelo da OpenAI com a chave dada, sem o modo estrito da saída estruturada. */
function openaiModel(model: string, apiKey: string): LanguageModel {
  return wrapLanguageModel({
    model: createOpenAI({ apiKey })(model),
    middleware: defaultSettingsMiddleware({
      settings: { providerOptions: { openai: { strictJsonSchema: false } } },
    }),
  });
}

/**
 * O modelo do OpenRouter com a chave dada: pede o custo da chamada, vai sem o modo estrito e manda
 * o schema da saída estruturada no subconjunto que a Anthropic aceita.
 */
function openrouterModel(model: string, apiKey: string): LanguageModel {
  return wrapLanguageModel({
    model: createOpenRouter({ apiKey })(model, {
      usage: { include: true },
      structuredOutputs: { strict: false },
    }),
    middleware: {
      transformParams: ({ params }) => {
        const format = params.responseFormat;
        if (format?.type !== 'json' || format.schema === undefined) {
          return Promise.resolve(params);
        }
        return Promise.resolve({
          ...params,
          responseFormat: { ...format, schema: forAnthropicGrammar(format.schema) },
        });
      },
    },
  });
}

/** Palavras do JSON Schema cujo valor é um mapa de nome para schema: o nome não é palavra-chave. */
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions']);
/** Palavras cujo valor é dado, não schema: ficam como estão. */
const SCHEMA_DATA = new Set(['const', 'enum', 'default', 'examples']);
/** Restrições que a saída estruturada da Anthropic não aceita; `minItems` é tratado à parte. */
const UNSUPPORTED = new Set([
  'minLength',
  'maxLength',
  'maxItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
]);

/**
 * Cópia do JSON Schema no subconjunto que a Anthropic aceita, em qualquer profundidade: `oneOf`
 * vira `anyOf`, as restrições de `UNSUPPORTED` e o `minItems` acima de 1 saem, e objeto sem
 * `additionalProperties` ganha `false`. Nada disso afrouxa o resultado: ele é conferido depois
 * pelo schema da receita.
 */
export function forAnthropicGrammar<Schema>(schema: Schema): Schema {
  if (Array.isArray(schema)) {
    return schema.map((item: unknown) => forAnthropicGrammar(item)) as Schema;
  }
  const node = record(schema);
  if (node === undefined) return schema;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (UNSUPPORTED.has(key)) continue;
    if (key === 'minItems' && typeof value === 'number' && value > 1) continue;
    if (SCHEMA_DATA.has(key)) {
      copy[key] = value;
    } else if (SCHEMA_MAPS.has(key)) {
      copy[key] = Object.fromEntries(
        Object.entries(record(value) ?? {}).map(([name, child]) => [
          name,
          forAnthropicGrammar(child),
        ]),
      );
    } else {
      copy[key === 'oneOf' && !Object.hasOwn(node, 'anyOf') ? 'anyOf' : key] =
        forAnthropicGrammar(value);
    }
  }
  if (node['type'] === 'object' && !Object.hasOwn(node, 'additionalProperties')) {
    copy['additionalProperties'] = false;
  }
  return copy as Schema;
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
  keys: ProviderKeys = {},
): ModelSet {
  const byId = new Map<string, ResolvedModel>();
  const resolve = (id: string): ResolvedModel => {
    let model = byId.get(id);
    if (model === undefined) {
      model = resolveModel(id, keys);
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

/** Do id (`<provedor>:<modelo>`) ao modelo; o boot prende as chaves dos provedores nesta função. */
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

/**
 * O modelo em vigor para a receita ou, quando o provedor dele está sem chave, o erro que diz qual:
 * quem gera o entrega ao `generateLogged`, que registra a execução como falha sem chamar o
 * provedor. Qualquer outra falha (configuração ilegível, modelo não suportado) rejeita.
 */
export async function modelOrMissingKey(
  models: ModelSet,
  recipeId: string,
): Promise<ResolvedModel | ProviderKeyMissingError> {
  try {
    return await models.forRecipe(recipeId);
  } catch (error) {
    if (error instanceof ProviderKeyMissingError) return error;
    throw error;
  }
}
