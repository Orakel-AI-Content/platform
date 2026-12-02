import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { runMigrations } from 'graphile-worker';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createTempDatabase,
  describeSchema,
  generatorMigrationCount,
  migrationRows,
  runMigrateCommand,
  type TempDatabase,
} from './helpers.ts';

// Motor e Backoffice no mesmo banco, em qualquer ordem (ADR 0034). As migrações do Backoffice
// entram pela pasta de SQL dele, por caminho de arquivo, nunca por import de código: um app não
// importa outro. Cada teste roda em bancos descartáveis (helpers.ts).

const BACKOFFICE_MIGRATIONS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../backoffice/drizzle',
);

async function migrateBackoffice(db: TempDatabase): Promise<void> {
  // Como o apps/backoffice/src/bin/migrate.ts: controle no schema padrão `drizzle` e a fila do
  // Graphile no schema padrão `graphile_worker`.
  await migrate(drizzle(db.pool), { migrationsFolder: BACKOFFICE_MIGRATIONS });
  await runMigrations({ pgPool: db.pool });
}

async function migrateGenerator(db: TempDatabase): Promise<void> {
  const run = await runMigrateCommand(db.url);
  expect(run.code, run.output).toBe(0);
}

/** O que é do Backoffice: tabelas do `public`, a fila dele e o controle de migrações. */
async function backofficeState(db: TempDatabase) {
  return {
    publicSchema: await describeSchema(db.pool, 'public'),
    queueSchema: await describeSchema(db.pool, 'graphile_worker'),
    controlSchema: await describeSchema(db.pool, 'drizzle'),
    applied: await migrationRows(db.pool, 'drizzle'),
  };
}

let reference: TempDatabase;
let shared: TempDatabase;
beforeEach(async () => {
  [reference, shared] = await Promise.all([createTempDatabase(), createTempDatabase()]);
  // Referência: só o Backoffice, sem o motor.
  await migrateBackoffice(reference);
});
afterEach(async () => {
  await Promise.all([reference.drop(), shared.drop()]);
});

describe('motor e Backoffice no mesmo banco', () => {
  it.each([
    ['Backoffice e depois o motor', [migrateBackoffice, migrateGenerator]],
    ['o motor e depois o Backoffice', [migrateGenerator, migrateBackoffice]],
  ] as const)(
    '%s: o Backoffice fica intacto, e o controle e a fila do motor nos schemas dele',
    async (_, steps) => {
      for (const step of steps) await step(shared);

      const expected = await backofficeState(reference);
      expect(expected.publicSchema.length).toBeGreaterThan(0);
      const actual = await backofficeState(shared);
      expect(actual.publicSchema).toEqual(expected.publicSchema);
      expect(expected.queueSchema.length).toBeGreaterThan(0);
      expect(actual.queueSchema).toEqual(expected.queueSchema);
      expect(actual.controlSchema).toEqual(expected.controlSchema);
      expect(actual.applied?.map((row) => row.split(' ').at(-1))).toEqual(
        expected.applied?.map((row) => row.split(' ').at(-1)),
      );

      expect(await migrationRows(shared.pool, 'generator')).toHaveLength(generatorMigrationCount());
      const generatorTables = await describeSchema(shared.pool, 'generator');
      expect(generatorTables.some((line) => line.startsWith('__drizzle_migrations.'))).toBe(true);
      expect(generatorTables.some((line) => line.startsWith('executions.'))).toBe(true);
      expect(await describeSchema(shared.pool, 'generator_worker')).toContainEqual(
        expect.stringMatching(/^_private_jobs\./),
      );
    },
  );
});
