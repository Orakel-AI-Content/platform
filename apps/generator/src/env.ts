// Ambiente do motor, validado no boot (ADR 0034). As mensagens de erro citam o nome da
// variável e nunca o valor: o token passaria para o log.
import { z } from 'zod';

export const EnvSchema = z.object({
  /** Porta do servidor HTTP, só na rede interna. */
  GENERATOR_PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  /** Versão em execução, devolvida pela saúde: a tag de imagem (a mesma do Backoffice). */
  GENERATOR_VERSION: z.string().min(1).default('local'),
  /**
   * Credencial que o Backoffice manda para chamar o motor. Não é o GENERATOR_TOKEN, que
   * autentica o sentido contrário (motor → Backoffice): um token por consumidor.
   */
  GENERATOR_SERVICE_TOKEN: z.string().min(32, 'O token tem pelo menos 32 caracteres'),
});
export type Env = z.infer<typeof EnvSchema>;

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
