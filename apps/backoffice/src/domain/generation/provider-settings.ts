import {
  ASSESS_RECIPE_ID,
  BRIEF_SUGGESTIONS_RECIPE_ID,
  CORRECT_RECIPE_ID,
  EXAMPLE_RECIPE_ID,
  IMAGE_PLAN_RECIPE_ID,
  REFERENCE_TEST_RECIPE_ID,
  RESEARCH_RECIPE_ID,
  SaveSettingsRequestSchema,
  SEO_RECIPE_ID,
  SITE_PROFILE_RECIPE_ID,
  TestCallRequestSchema,
  WRITE_RECIPE_ID,
  type CatalogModel,
  type ImageCatalogModel,
  type ImageChoice,
  type ImageSettingsProvider,
  type SettingsProvider,
  type SettingsResponse,
} from '@orakel/generator-contract';

import { requireRole, type Actor } from '../access/rbac.ts';
import {
  getSettings,
  saveSettings,
  testCall,
  type GeneratorClientOptions,
} from '../generator/client.ts';
import { OTHER_KIND, RECIPE_KINDS } from './generation-kinds.ts';

// Configuração do provedor de IA (workspace#200): vale para a instalação inteira, fica no motor
// e só o `admin` a vê (`generation.configure`). A permissão vem antes de qualquer chamada ao
// motor. A resposta do motor nunca leva chave de provedor, e nada dela é registrado em log aqui.

/**
 * Desfecho da leitura: `forbidden` sem chamar o motor; `unavailable` com o motor não configurado
 * neste ambiente, fora do ar ou fora do contrato; `ok` com a configuração em vigor e os
 * provedores.
 */
export type ProviderSettingsRead =
  | { status: 'forbidden' }
  | { status: 'unavailable' }
  | { status: 'ok'; settings: SettingsResponse };

/** A configuração em vigor, lida do motor, se o `actor` pode configurar o provedor de IA. */
export async function readProviderSettings(
  actor: Actor,
  options: GeneratorClientOptions | null,
): Promise<ProviderSettingsRead> {
  if (!requireRole(actor, 'generation.configure').ok) return { status: 'forbidden' };
  if (options === null) return { status: 'unavailable' };
  const result = await getSettings(options);
  return result.ok ? { status: 'ok', settings: result.value } : { status: 'unavailable' };
}

/**
 * Nome de cada provedor, de texto ou de imagem, como a pessoa o lê; `fixture` é o modo simulado
 * da instalação.
 */
export const PROVIDER_LABEL: Record<SettingsProvider | ImageSettingsProvider | 'fixture', string> =
  {
    anthropic: 'Anthropic',
    openai: 'OpenAI',
    openrouter: 'OpenRouter',
    google: 'Google',
    fixture: 'Simulado (fixture)',
  };

/**
 * Tipo de texto de uma receita: o nome da tabela de tipos quando ela tem um próprio; senão, o id
 * da receita, para quem configura saber qual receita usa qual modelo (e não "Outros").
 */
export function recipeLabel(recipeId: string): string {
  const kind = Object.hasOwn(RECIPE_KINDS, recipeId) ? RECIPE_KINDS[recipeId] : undefined;
  return kind === undefined || kind === OTHER_KIND ? recipeId : kind;
}

/**
 * Receitas que o formulário oferece, uma linha cada: as do contrato, na ordem em que a pessoa as
 * encontra (perfil, pautas, as etapas do artigo e as da tela de teste). O motor recusa a que não
 * está no registro dele; receita nova no motor ganha uma linha aqui, como em `RECIPE_KINDS`.
 */
export const CONFIGURABLE_RECIPE_IDS = [
  SITE_PROFILE_RECIPE_ID,
  BRIEF_SUGGESTIONS_RECIPE_ID,
  RESEARCH_RECIPE_ID,
  WRITE_RECIPE_ID,
  SEO_RECIPE_ID,
  IMAGE_PLAN_RECIPE_ID,
  ASSESS_RECIPE_ID,
  CORRECT_RECIPE_ID,
  EXAMPLE_RECIPE_ID,
  REFERENCE_TEST_RECIPE_ID,
] as const;

/** Um provedor como o formulário o mostra: nome, se pode ser escolhido e os modelos dele. */
export type ProviderFormProvider = {
  id: SettingsProvider;
  label: string;
  available: boolean;
  models: CatalogModel[];
};

/** Um provedor de imagem como o formulário o mostra (workspace#205). */
export type ImageFormProvider = {
  id: ImageSettingsProvider;
  label: string;
  available: boolean;
  models: ImageCatalogModel[];
};

/**
 * O que o formulário recebe da página, já serializável: as linhas de receita com o rótulo, os
 * provedores, de texto e de imagem, e os valores iniciais. `provider` nulo e modelo `''` são
 * campo sem escolha.
 */
export type ProviderFormOptions = {
  recipes: { id: string; label: string }[];
  providers: ProviderFormProvider[];
  imageProviders: ImageFormProvider[];
  defaults: {
    provider: SettingsProvider | null;
    defaultModel: string;
    recipeModels: Record<string, string>;
    image: { provider: ImageSettingsProvider | null; model: string };
  };
};

/**
 * Opções e valores iniciais do formulário a partir da configuração em vigor. Só vira valor
 * inicial o que o motor aceitaria salvar: provedor disponível e modelo do catálogo dele. O resto
 * (instalação em `fixture`, modelo fora do catálogo, provedor que perdeu a chave) abre sem
 * escolha, e salvar exige escolher. A imagem só abre escolhida com o par inteiro válido (provedor
 * de imagem disponível e modelo da lista dele): ela é opcional ao salvar, e um provedor sem
 * modelo barraria o envio da escolha de texto.
 */
export function providerFormOptions({
  current,
  providers,
  imageProviders,
}: SettingsResponse): ProviderFormOptions {
  const image = imageProviders.find(
    ({ id, available, models }) =>
      available &&
      id === current.image.provider &&
      models.some((model) => model.id === current.image.model),
  );
  const chosen = providers.find(({ id, available }) => available && id === current.provider);
  const valid = (model: string | undefined): string =>
    model !== undefined && chosen?.models.some(({ id }) => id === model) ? model : '';
  return {
    recipes: CONFIGURABLE_RECIPE_IDS.map((id) => ({ id, label: recipeLabel(id) })),
    providers: providers.map(({ id, available, models }) => ({
      id,
      label: PROVIDER_LABEL[id],
      available,
      models,
    })),
    imageProviders: imageProviders.map(({ id, available, models }) => ({
      id,
      label: PROVIDER_LABEL[id],
      available,
      models,
    })),
    defaults: {
      provider: chosen?.id ?? null,
      defaultModel: valid(current.defaultModel),
      recipeModels: Object.fromEntries(
        CONFIGURABLE_RECIPE_IDS.map((id) => [
          id,
          valid(Object.hasOwn(current.recipeModels, id) ? current.recipeModels[id] : undefined),
        ]),
      ),
      image:
        image === undefined
          ? { provider: null, model: '' }
          : { provider: image.id, model: current.image.model },
    },
  };
}

/**
 * A escolha do formulário; receita sem modelo (ausente ou vazia) usa o padrão. Sem `image`, o
 * motor mantém a escolha de imagem como está.
 */
export type ProviderChoice = {
  provider: SettingsProvider;
  defaultModel: string;
  recipeModels: Readonly<Record<string, string | undefined>>;
  image?: ImageChoice | undefined;
};

/**
 * Desfecho do salvar: `forbidden` sem chamar o motor; `unavailable` com o motor não configurado,
 * fora do ar ou fora do contrato; `refused` quando a escolha não vale (provedor sem chave, modelo
 * fora do catálogo, de texto ou de imagem, receita fora do registro) e nada foi gravado; `ok` com a configuração nova.
 */
export type ProviderSettingsSave =
  | { status: 'forbidden' }
  | { status: 'unavailable' }
  | { status: 'refused' }
  | { status: 'ok'; settings: SettingsResponse };

/**
 * Salva a escolha no motor, se o `actor` pode configurar o provedor de IA. Quem salvou é sempre
 * o e-mail do `actor`, nunca um valor da tela. A regra da escolha é do motor; aqui só saem as
 * receitas deixadas sem modelo. A escolha de imagem, se veio, vai junto, no mesmo pedido.
 */
export async function saveProviderSettings(
  actor: Actor,
  options: GeneratorClientOptions | null,
  choice: ProviderChoice,
): Promise<ProviderSettingsSave> {
  if (!requireRole(actor, 'generation.configure').ok) return { status: 'forbidden' };
  if (options === null) return { status: 'unavailable' };
  const request = SaveSettingsRequestSchema.safeParse({
    provider: choice.provider,
    defaultModel: choice.defaultModel,
    recipeModels: Object.fromEntries(
      Object.entries(choice.recipeModels).filter(
        ([, model]) => model !== undefined && model !== '',
      ),
    ),
    ...(choice.image === undefined ? {} : { image: choice.image }),
    savedBy: actor.email,
  });
  if (!request.success) return { status: 'refused' };
  const result = await saveSettings(options, request.data);
  if (result.ok) return { status: 'ok', settings: result.value };
  return { status: result.error.kind === 'generator' ? 'refused' : 'unavailable' };
}

/** Pedido fixo da chamada de teste: curto, para a resposta caber no prazo e custar pouco. */
export const PROVIDER_TEST_PROMPT = 'Responda apenas com a palavra: ok';

/**
 * Desfecho do teste de uma escolha ainda não salva: `forbidden` sem chamar o motor; `unavailable`
 * com o motor fora; `invalid` quando o motor recusa o pedido (modelo fora do catálogo);
 * `not_available` (provedor sem chave), `rejected` (o provedor recusou, com o status HTTP dele,
 * se houve) e `timeout` (sem resposta no prazo) vêm do provedor; `ok` leva o modelo que respondeu.
 * Nenhum leva a mensagem do provedor nem a do cliente do motor.
 */
export type ProviderChoiceTest =
  | { status: 'forbidden' }
  | { status: 'unavailable' }
  | { status: 'invalid' }
  | { status: 'not_available' }
  | { status: 'rejected'; providerStatus: number | null }
  | { status: 'timeout' }
  | { status: 'ok'; model: string };

/** Faz a chamada real com o provedor e o modelo dados, sem gravar nada. */
export async function testProviderChoice(
  actor: Actor,
  options: GeneratorClientOptions | null,
  choice: { provider: SettingsProvider; model: string },
): Promise<ProviderChoiceTest> {
  if (!requireRole(actor, 'generation.configure').ok) return { status: 'forbidden' };
  if (options === null) return { status: 'unavailable' };
  const request = TestCallRequestSchema.safeParse({ prompt: PROVIDER_TEST_PROMPT, ...choice });
  if (!request.success) return { status: 'invalid' };
  const result = await testCall(options, PROVIDER_TEST_PROMPT, choice);
  if (result.ok) return { status: 'ok', model: result.value.model };
  const { error } = result;
  if (error.kind === 'generator') return { status: 'invalid' };
  if (error.kind !== 'provider') return { status: 'unavailable' };
  if (error.reason === 'provider_not_available') return { status: 'not_available' };
  if (error.reason === 'provider_timeout') return { status: 'timeout' };
  return { status: 'rejected', providerStatus: error.providerStatus };
}
