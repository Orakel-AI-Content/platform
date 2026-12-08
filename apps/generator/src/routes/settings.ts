// Configuração do provedor de IA (workspace#200): ler a que está em vigor e salvar uma escolha.
//
// Ler devolve a escolha salva (generator.settings) ou, enquanto ninguém salvou, o LLM_MODEL e o
// LLM_RECIPE_MODELS da instalação como estão, mesmo com modelo fora do catálogo; junto vão a
// disponibilidade dos provedores e os modelos de cada um, com o preço cadastrado ou nulo.
//
// Salvar recusa com bad_request, sem gravar: provedor indisponível, modelo fora do catálogo do
// provedor escolhido (o modelo por receita é sempre desse provedor) e receita fora do registro.
// A mensagem da recusa diz qual regra falhou e nunca repete o valor recebido: um campo
// preenchido por engano com uma chave não volta na resposta.
//
// A disponibilidade chega do boot como booleano (llm/catalog.ts): a chave do provedor nunca
// passa por aqui, então não tem como ir para resposta, log ou banco. Salvar não interrompe a
// chamada em curso: a escolha vale a partir da próxima chamada paga, que lê esta mesma linha
// (llm/model.ts, `settingsModels`).
import {
  SaveSettingsRequestSchema,
  SettingsResponseSchema,
  type CurrentSettings,
  type ErrorCode,
  type SettingsResponse,
} from '@orakel/generator-contract';
import type { Logger } from 'pino';
import {
  isCatalogModel,
  providerStatuses,
  refuseChoice,
  type ProviderAvailability,
} from '../llm/catalog.ts';
import { getRecipe } from '../recipes/registry.ts';
import type { SavedSettings, SettingsStore } from '../settings.ts';

export const SETTINGS_PATH = '/v1/settings';

/** O que vale enquanto ninguém salvou: LLM_MODEL e LLM_RECIPE_MODELS, já validados no boot. */
export type InstallationSettings = {
  defaultModel: string;
  recipeModels: Readonly<Record<string, string>>;
};

export type SettingsContext = {
  store: SettingsStore;
  installation: InstallationSettings;
  availability: ProviderAvailability;
};

export type SettingsResult =
  { ok: true; value: SettingsResponse } | { ok: false; code: ErrorCode; message: string };

export type SaveSettingsOptions = { logger?: Logger | undefined; now?: () => Date };

/** `fixture` ou o prefixo do modelo (`anthropic:<modelo>` → `anthropic`). */
function installationProvider(model: string): string {
  return model === 'fixture' ? 'fixture' : (model.split(':', 1)[0] ?? '');
}

function current(saved: SavedSettings | null, installation: InstallationSettings): unknown {
  if (saved === null) {
    return {
      origin: 'installation',
      provider: installationProvider(installation.defaultModel),
      defaultModel: installation.defaultModel,
      recipeModels: installation.recipeModels,
    };
  }
  return {
    origin: 'saved',
    provider: saved.provider,
    defaultModel: saved.defaultModel,
    recipeModels: saved.recipeModels,
    savedBy: saved.savedBy,
    savedAt: saved.savedAt.toISOString(),
  } satisfies CurrentSettings;
}

/** Monta a resposta e a confere pelo contrato; fora dele é defeito do motor (500 internal). */
function respond(saved: SavedSettings | null, context: SettingsContext): SettingsResult {
  return {
    ok: true,
    value: SettingsResponseSchema.parse({
      current: current(saved, context.installation),
      providers: providerStatuses(context.availability),
    }),
  };
}

export async function readSettings(context: SettingsContext): Promise<SettingsResult> {
  return respond(await context.store.read(), context);
}

const refuse = (message: string): SettingsResult => ({ ok: false, code: 'bad_request', message });

export async function saveSettings(
  context: SettingsContext,
  body: unknown,
  { logger, now = () => new Date() }: SaveSettingsOptions = {},
): Promise<SettingsResult> {
  const request = SaveSettingsRequestSchema.safeParse(body);
  if (!request.success) {
    return refuse('Corpo inválido: envie { provider, defaultModel, recipeModels, savedBy }');
  }
  const { provider, defaultModel, recipeModels, savedBy } = request.data;
  const refusal = refuseChoice(context.availability, provider, defaultModel);
  if (refusal === 'provider_unavailable') return refuse(`Provedor indisponível: ${provider}`);
  if (refusal === 'model_not_in_catalog') {
    return refuse(`Modelo padrão fora do catálogo de ${provider}`);
  }
  for (const [recipeId, model] of Object.entries(recipeModels)) {
    if (!getRecipe(recipeId).ok) return refuse('Receita fora do registro');
    if (!isCatalogModel(provider, model)) {
      return refuse(`Modelo de receita fora do catálogo de ${provider}`);
    }
  }

  const saved = await context.store.save({
    provider,
    defaultModel,
    recipeModels,
    savedBy,
    savedAt: now(),
  });
  logger?.info({ provider, defaultModel, recipeModels }, 'configuração do provedor de IA salva');
  return respond(saved, context);
}
