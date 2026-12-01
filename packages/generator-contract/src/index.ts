// Contrato HTTP entre o Backoffice e o motor de geração (apps/generator), que conversam pela
// rede interna. Pacote à parte, só com Zod, porque um app não importa o outro: o motor valida
// o que recebe e o que devolve, o Backoffice valida a resposta antes de usar.
//
//   saúde           motor → Backoffice   HealthSchema
//   chamada de teste Backoffice → motor  TestCallRequestSchema
//                    motor → Backoffice  TestCallResponseSchema
//   executar receita Backoffice → motor  RunRecipeRequestSchema (geração ou ajuste)
//                    motor → Backoffice  RunRecipeResponseSchema
//                    falha               RunRecipeErrorResponseSchema
//   qualquer falha   motor → Backoffice  ErrorResponseSchema
//
// Execuções e custo entram depois, de forma aditiva.
import { z } from 'zod';

export const CONTRACT_VERSION = 1;

export const HealthSchema = z.object({
  status: z.literal('ok'),
  /** Versão do motor em execução (a mesma tag de imagem do Backoffice). */
  version: z.string().min(1),
  contractVersion: z.literal(CONTRACT_VERSION),
});
export type Health = z.infer<typeof HealthSchema>;

export const TestCallRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(4000),
});
export type TestCallRequest = z.infer<typeof TestCallRequestSchema>;

/** Uso em tokens, separado por tipo porque o provedor cobra cada um por um preço. */
export const UsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const TestCallResponseSchema = z.object({
  text: z.string(),
  /** Modelo que respondeu de fato, para o custo ser calculado depois. */
  model: z.string().min(1),
  usage: UsageSchema,
});
export type TestCallResponse = z.infer<typeof TestCallResponseSchema>;

/**
 * Seções do perfil do site, na ordem em que aparecem para a pessoa: tema e público, linha
 * editorial e estilo, SEO, monetização, estilo visual e ficha de fatos. Os rótulos ficam com a
 * interface; o contrato só conhece os ids.
 */
export const PROFILE_SECTION_IDS = [
  'theme_audience',
  'editorial_style',
  'seo',
  'monetization',
  'visual_style',
  'fact_sheet',
] as const;
export const ProfileSectionIdSchema = z.enum(PROFILE_SECTION_IDS);
export type ProfileSectionId = z.infer<typeof ProfileSectionIdSchema>;

/** Tetos de tamanho, em caracteres, de cada texto que vai ao motor ou volta dele. */
export const PROFILE_SECTION_MAX_LENGTH = 20_000;
export const EXTRA_INSTRUCTIONS_MAX_LENGTH = 4000;
export const COMMENT_MAX_LENGTH = 2000;
export const SUMMARY_MAX_LENGTH = 2000;

/**
 * Perfil como mapa seção → texto. Seção ausente ou vazia não é erro de contrato: quem decide
 * se ela falta é a receita, que responde com MissingSectionsErrorSchema. Id desconhecido é.
 * A ficha de fatos trafega como texto; estruturá-la depois é mudança aditiva.
 */
export const ProfileSchema = z.partialRecord(
  ProfileSectionIdSchema,
  z.string().trim().max(PROFILE_SECTION_MAX_LENGTH),
);
export type Profile = z.infer<typeof ProfileSchema>;

/** Resumo do que já foi alterado no texto: o motor o escreve, a tela o guarda e o reenvia. */
export const SummarySchema = z.string().trim().max(SUMMARY_MAX_LENGTH);

const runRecipeBase = {
  recipeId: z.string().min(1).max(100),
  profile: ProfileSchema,
  /** Instruções extras do site para este tipo de texto; a receita prevalece no estrutural. */
  extraInstructions: z.string().trim().max(EXTRA_INSTRUCTIONS_MAX_LENGTH).optional(),
};

export const RunRecipeRequestSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('generate'), ...runRecipeBase }),
  z.object({
    mode: z.literal('adjust'),
    ...runRecipeBase,
    /** Proposta aberta na tela, no formato de saída da receita (o motor a valida). */
    currentOutput: z.unknown(),
    comment: z.string().trim().min(1).max(COMMENT_MAX_LENGTH),
    summary: SummarySchema,
  }),
]);
export type RunRecipeRequest = z.infer<typeof RunRecipeRequestSchema>;

export const RunRecipeResponseSchema = z.object({
  /** Saída no formato da receita; quem consome valida com o schema de saída dela. */
  output: z.unknown(),
  /** Receita e versão que produziram a saída. */
  recipe: z.object({
    id: z.string().min(1),
    version: z.number().int().positive(),
  }),
  model: z.string().min(1),
  usage: UsageSchema,
  /** Resumo atualizado dos ajustes; numa geração pode vir vazio. */
  summary: SummarySchema,
});
export type RunRecipeResponse = z.infer<typeof RunRecipeResponseSchema>;

/** Receita de exemplo da fundação (workspace#184): um texto curto, sem outra estrutura. */
export const EXAMPLE_RECIPE_ID = 'example';
export const ExampleRecipeOutputSchema = z.object({
  text: z.string().trim().min(1),
});
export type ExampleRecipeOutput = z.infer<typeof ExampleRecipeOutputSchema>;

/** Códigos estáveis: o Backoffice decide pelo código, nunca pelo texto da mensagem. */
export const ERROR_CODES = [
  'bad_request',
  'unauthorized',
  'not_found',
  'provider_unavailable',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ErrorResponseSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string().min(1),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/**
 * Seção do perfil exigida pela receita e ausente ou vazia: a geração não roda e a tela mostra
 * quais faltam. Schema próprio, fora de ERROR_CODES, para o erro comum seguir sem a lista.
 */
export const MissingSectionsErrorSchema = z.object({
  error: z.object({
    code: z.literal('missing_profile_sections'),
    message: z.string().min(1),
    missingSections: z.array(ProfileSectionIdSchema).min(1),
  }),
});
export type MissingSectionsError = z.infer<typeof MissingSectionsErrorSchema>;

/** Qualquer falha de "executar receita": um erro comum ou o de seção ausente. */
export const RunRecipeErrorResponseSchema = z.union([
  MissingSectionsErrorSchema,
  ErrorResponseSchema,
]);
export type RunRecipeErrorResponse = z.infer<typeof RunRecipeErrorResponseSchema>;
