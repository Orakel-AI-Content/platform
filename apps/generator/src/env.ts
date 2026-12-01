// Ambiente do motor, validado no boot (ADR 0034). As mensagens de erro citam o nome da
// variável e nunca o valor: o token e a chave do provedor passariam para o log.
import { z } from 'zod';

/** Vazio conta como ausente: o compose repassa variável não definida como ''. */
const blankAsUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

/** Modelo do LLM: `fixture` (sem rede, para os testes) ou `anthropic:<modelo>`, como no Backoffice. */
export const DEFAULT_LLM_MODEL = 'anthropic:claude-haiku-5-5';
const llmModel = z
  .string()
  .regex(/^(fixture|anthropic:[a-z0-9][a-z0-9.-]*)$/, 'Use fixture ou anthropic:<modelo>');

const EnvObjectSchema = z.object({
  /** Porta do servidor HTTP, só na rede interna. */
  GENERATOR_PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  /** Versão em execução, devolvida pela saúde: a tag de imagem (a mesma do Backoffice). */
  GENERATOR_VERSION: z.string().min(1).default('local'),
  /**
   * Credencial que o Backoffice manda para chamar o motor. Não é o GENERATOR_TOKEN, que
   * autentica o sentido contrário (motor → Backoffice): um token por consumidor.
   */
  GENERATOR_SERVICE_TOKEN: z.string().min(32, 'O token tem pelo menos 32 caracteres'),
  /**
   * Postgres do motor: a mesma URL do Backoffice (sem papel próprio), com os dados no schema
   * `generator` (ADR 0034). O compose a monta a partir de POSTGRES_USER e POSTGRES_PASSWORD.
   */
  DATABASE_URL: blankAsUndefined(z.url()),
  /** Modelo único do motor, por enquanto; `fixture` responde sem chamar o provedor. */
  LLM_MODEL: blankAsUndefined(llmModel.default(DEFAULT_LLM_MODEL)),
  /** Chave do provedor; obrigatória fora de `fixture`. */
  LLM_API_KEY: blankAsUndefined(z.string().min(1).optional()),
});

/**
 * Regra cruzada roda mesmo com outro campo inválido, para o check-env listar tudo numa rodada
 * (platform#1020); sem o `when`, o Zod a pula quando o objeto já tem issue. Fica calada quando a
 * própria condição é inválida: esse campo já tem a linha dele.
 */
const whenValid =
  (...fields: string[]) =>
  (payload: z.core.ParsePayload): boolean =>
    !payload.issues.some((issue) => fields.includes(String(issue.path?.[0])));

export const EnvSchema = EnvObjectSchema.refine(
  (env) => env.LLM_MODEL === 'fixture' || env.LLM_API_KEY !== undefined,
  {
    message: 'Defina LLM_API_KEY, ou LLM_MODEL=fixture para responder sem LLM',
    path: ['LLM_API_KEY'],
    when: whenValid('LLM_MODEL'),
  },
);
export type Env = z.infer<typeof EnvSchema>;

/**
 * Só o que as migrações (src/bin/migrate.ts) leem: o one-shot não precisa do token nem da chave
 * do LLM, e não deve ser barrado por elas.
 */
export const DatabaseEnvSchema = EnvObjectSchema.pick({ DATABASE_URL: true });

export class EnvError extends Error {
  override name = 'EnvError';
}

/** Valida o ambiente; a mensagem lista cada variável com problema, sem o valor recebido. */
export function parseEnv(env: NodeJS.ProcessEnv): Env {
  const parsed = EnvSchema.safeParse(env);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new EnvError(`Variáveis do motor inválidas — ${problems}`);
}
