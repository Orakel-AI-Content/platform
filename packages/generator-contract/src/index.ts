// Contrato HTTP entre o Backoffice e o motor de geração (apps/generator), que conversam pela
// rede interna. Pacote à parte, só com Zod, porque um app não importa o outro: o motor valida
// o que recebe e o que devolve, o Backoffice valida a resposta antes de usar.
//
//   saúde           motor → Backoffice   HealthSchema
//   chamada de teste Backoffice → motor  TestCallRequestSchema
//                    motor → Backoffice  TestCallResponseSchema
//   qualquer falha   motor → Backoffice  ErrorResponseSchema
//
// "Executar receita", execuções e custo entram depois, de forma aditiva.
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
