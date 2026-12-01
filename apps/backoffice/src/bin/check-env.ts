import type * as z from 'zod';

import {
  BuildRunnerEnvSchema,
  EnvSchema,
  SentryAlertEnvSchema,
  ZoneCheckEnvSchema,
} from '../env.ts';

// Conferência do ambiente de um serviço do compose (workspace#132, CA2): o deploy.sh a roda com
// a imagem da versão nova antes da troca, para barrar a versão que exige uma variável ausente.
// Aplica os mesmos schemas que o processo aplica no boot, sem regra própria. Só o nome da
// variável e a mensagem do schema, nunca o valor.
//
//   node src/bin/check-env.ts <serviço>   0 ok · 1 ambiente inválido · 2 serviço desconhecido

/** Schemas que cada serviço aplica no boot; mude junto com o arquivo citado. */
export const SERVICE_SCHEMAS = {
  /** src/bin/migrate.ts, pelo runProcess. */
  'backoffice-migrate': [EnvSchema],
  /** src/instrumentation.ts. */
  'backoffice-web': [EnvSchema],
  /** src/bin/worker.ts: runProcess, a conferência da zona e o aviso de erros no Slack. */
  'backoffice-worker': [EnvSchema, ZoneCheckEnvSchema, SentryAlertEnvSchema],
  /** src/bin/build-runner.ts. */
  'build-runner': [EnvSchema, BuildRunnerEnvSchema],
} satisfies Record<string, readonly z.ZodType[]>;

export type Service = keyof typeof SERVICE_SCHEMAS;

export const EXIT_OK = 0;
export const EXIT_INVALID = 1;
export const EXIT_USAGE = 2;

export type CheckResult =
  { kind: 'ok' } | { kind: 'invalid'; lines: string[] } | { kind: 'unknown-service' };

function isService(name: string | undefined): name is Service {
  return name !== undefined && Object.hasOwn(SERVICE_SCHEMAS, name);
}

/** Tudo o que falta ou é inválido, de todos os schemas do serviço, sem repetir linha. */
export function checkEnv(
  service: string | undefined,
  source: Record<string, string | undefined>,
): CheckResult {
  if (!isService(service)) return { kind: 'unknown-service' };
  const lines = new Set<string>();
  for (const schema of SERVICE_SCHEMAS[service]) {
    const parsed = schema.safeParse(source);
    if (parsed.success) continue;
    // Só o caminho e a mensagem: `issue.input` traria o valor (um token).
    for (const issue of parsed.error.issues)
      lines.add(`- ${issue.path.join('.')}: ${issue.message}`);
  }
  return lines.size === 0 ? { kind: 'ok' } : { kind: 'invalid', lines: [...lines] };
}

if (import.meta.main) {
  const service = process.argv[2];
  const result = checkEnv(service, process.env);
  switch (result.kind) {
    case 'ok':
      console.log(`ambiente de ${service} ok`);
      process.exitCode = EXIT_OK;
      break;
    case 'invalid':
      console.error(`Variáveis de ${service} inválidas ou ausentes:\n${result.lines.join('\n')}`);
      process.exitCode = EXIT_INVALID;
      break;
    case 'unknown-service':
      console.error(
        `Serviço desconhecido: ${service ?? '(nenhum)'}. Use um de: ${Object.keys(SERVICE_SCHEMAS).join(', ')}`,
      );
      process.exitCode = EXIT_USAGE;
      break;
  }
}
