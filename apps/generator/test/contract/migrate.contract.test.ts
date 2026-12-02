import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createTempDatabase,
  describeSchema,
  generatorMigrationCount,
  migrationRows,
  runMigrateCommand,
  userSchemas,
  type TempDatabase,
} from './helpers.ts';

let db: TempDatabase;
beforeEach(async () => {
  db = await createTempDatabase();
});
afterEach(async () => {
  await db.drop();
});

describe('comando de migração do motor (src/bin/migrate.ts)', () => {
  it('num Postgres vazio, cria o schema generator com as tabelas do motor e o controle', async () => {
    const run = await runMigrateCommand(db.url);
    expect(run.code, run.output).toBe(0);

    expect(await userSchemas(db.pool)).toEqual(['generator', 'public']);
    const { rows } = await db.pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'generator'
        order by table_name`,
    );
    expect(rows.map((r) => r.table_name)).toEqual([
      '__drizzle_migrations',
      'executions',
      'production_steps',
      'productions',
    ]);
    expect(await migrationRows(db.pool, 'generator')).toHaveLength(generatorMigrationCount());
    expect(await describeSchema(db.pool, 'public')).toEqual([]);
  });

  it('rodado de novo, não altera nada e termina com sucesso', async () => {
    expect((await runMigrateCommand(db.url)).code).toBe(0);
    const schema = await describeSchema(db.pool, 'generator');
    const applied = await migrationRows(db.pool, 'generator');

    const again = await runMigrateCommand(db.url);
    expect(again.code, again.output).toBe(0);
    expect(await describeSchema(db.pool, 'generator')).toEqual(schema);
    expect(await migrationRows(db.pool, 'generator')).toEqual(applied);
    expect(await userSchemas(db.pool)).toEqual(['generator', 'public']);
  });
});
