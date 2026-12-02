// Migrações do motor: node src/bin/migrate.ts (pnpm db:migrate). One-shot e idempotente: aplica
// o que falta de drizzle/ e sai; rodar de novo não muda nada. Tabelas e controle das migrações
// (generator.__drizzle_migrations) no schema `generator`, nunca no do Backoffice (ADR 0034).
// Depois, as da fila do Graphile, no schema `generator_worker` (src/jobs/runner.ts), nunca no
// `graphile_worker` do Backoffice.
//
// Valida só a DATABASE_URL (DatabaseEnvSchema, o mesmo do check-env generator-migrate). Sai com 1
// e uma linha no log quando falta a variável ou a migração falha, sem a URL. Em produção roda
// no serviço generator-migrate, antes do generator subir.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Logger } from 'pino';

import { createDb, createPool, type Db } from '../db/client.ts';
import { DatabaseEnvSchema } from '../env.ts';
import { migrateQueue } from '../jobs/runner.ts';
import { createLogger } from './serve.ts';

export const MIGRATIONS_FOLDER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../drizzle',
);
export const MIGRATIONS_SCHEMA = 'generator';

/** Aplica as migrações pendentes do motor. */
export async function migrateGenerator(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER, migrationsSchema: MIGRATIONS_SCHEMA });
}

export async function runMigrate(
  env: NodeJS.ProcessEnv = process.env,
  logger: Logger = createLogger(),
): Promise<number> {
  const parsed = DatabaseEnvSchema.safeParse(env);
  if (!parsed.success) {
    // Só o caminho e a mensagem: `issue.input` traria a URL, com a senha.
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    logger.fatal(`Variáveis do motor inválidas — ${problems.join('; ')}`);
    return 1;
  }
  const pool = createPool(parsed.data.DATABASE_URL, logger);
  try {
    await migrateGenerator(createDb(pool));
    await migrateQueue(pool, logger);
    logger.info('migrações do motor aplicadas');
    return 0;
  } catch (error) {
    logger.fatal({ err: error }, 'falha ao migrar o banco do motor');
    return 1;
  } finally {
    await pool.end();
  }
}

if (import.meta.main) process.exitCode = await runMigrate();
