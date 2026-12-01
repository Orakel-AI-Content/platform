import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';

import pg from 'pg';

import { MIGRATIONS_FOLDER, MIGRATIONS_SCHEMA } from '../../src/bin/migrate.ts';
import type { Db } from '../../src/db/client.ts';

// Banco dos testes de contrato: DATABASE_URL (no CI, o Postgres do job de contrato, o mesmo do
// Backoffice e possivelmente ao mesmo tempo). Para nunca tocar o `public`, o `drizzle` nem o
// `graphile_worker` desse banco, cada teste cria um banco descartável ao lado dele e o remove no
// fim: o que roda nele (inclusive as migrações do Backoffice) não alcança a suíte do Backoffice.

function baseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Defina DATABASE_URL para os testes de contrato');
  return url;
}

export interface TempDatabase {
  url: string;
  pool: pg.Pool;
  drop: () => Promise<void>;
}

/** Banco vazio e descartável no mesmo servidor de DATABASE_URL. */
export async function createTempDatabase(): Promise<TempDatabase> {
  const name = `generator_contract_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: baseUrl() });
  await admin.connect();
  try {
    await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(baseUrl());
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
  return {
    url: url.toString(),
    pool,
    drop: async () => {
      await pool.end();
      const client = new pg.Client({ connectionString: baseUrl() });
      await client.connect();
      try {
        await client.query(`drop database if exists "${name}" with (force)`);
      } finally {
        await client.end();
      }
    },
  };
}

const MIGRATE = new URL('../../src/bin/migrate.ts', import.meta.url).pathname;

/** Roda o comando de migração do motor como processo, sem herdar o ambiente do teste. */
export async function runMigrateCommand(
  databaseUrl: string,
): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, [MIGRATE], {
    env: { PATH: process.env.PATH ?? '', DATABASE_URL: databaseUrl },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const [code] = (await once(child, 'exit')) as [number | null];
  return { code, output };
}

/** Tabelas, colunas e restrições de um schema, em ordem estável: o retrato para comparar. */
export async function describeSchema(pool: pg.Pool, schema: string): Promise<string[]> {
  const { rows: columns } = await pool.query<{ line: string }>(
    `select table_name || '.' || column_name || ':' || data_type || ':' || is_nullable as line
       from information_schema.columns where table_schema = $1`,
    [schema],
  );
  const { rows: constraints } = await pool.query<{ line: string }>(
    `select c.conrelid::regclass::text || ' ' || c.conname || ' ' || pg_get_constraintdef(c.oid) as line
       from pg_constraint c join pg_namespace n on n.oid = c.connamespace
      where n.nspname = $1`,
    [schema],
  );
  const { rows: indexes } = await pool.query<{ line: string }>(
    `select indexdef as line from pg_indexes where schemaname = $1`,
    [schema],
  );
  return [...columns, ...constraints, ...indexes].map((r) => r.line).sort();
}

/** Linhas do controle de migrações de um schema (hash e data), ou null se a tabela não existe. */
export async function migrationRows(pool: pg.Pool, schema: string): Promise<string[] | null> {
  const { rows } = await pool.query<{ exists: string | null }>(
    `select to_regclass($1)::text as exists`,
    [`"${schema}"."__drizzle_migrations"`],
  );
  if (rows[0]?.exists == null) return null;
  const { rows: applied } = await pool.query<{ hash: string; created_at: string }>(
    `select hash, created_at::text from "${schema}"."__drizzle_migrations" order by id`,
  );
  return applied.map((r) => `${r.created_at} ${r.hash}`);
}

/** Schemas que não são do sistema. */
export async function userSchemas(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ nspname: string }>(
    `select nspname from pg_namespace
      where nspname not like 'pg\\_%' and nspname <> 'information_schema' order by nspname`,
  );
  return rows.map((r) => r.nspname);
}

type Journal = { entries: { idx: number; tag: string }[] };

function readJournal(folder: string): Journal {
  return JSON.parse(readFileSync(path.join(folder, 'meta/_journal.json'), 'utf8')) as Journal;
}

/** Quantas migrações o motor tem em drizzle/ (o journal). */
export function generatorMigrationCount(): number {
  return readJournal(MIGRATIONS_FOLDER).entries.length;
}

/**
 * Aplica só as migrações até `tag` (inclusive), a partir de uma cópia de drizzle/ com o journal
 * cortado: para testar uma migração sobre um banco que já tem dados das anteriores.
 */
export async function migrateUpTo(db: Db, tag: string): Promise<void> {
  const folder = mkdtempSync(path.join(tmpdir(), 'generator-migrations-'));
  try {
    cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journal = readJournal(folder);
    const last = journal.entries.findIndex((entry) => entry.tag === tag);
    if (last === -1) throw new Error(`Migração inexistente: ${tag}`);
    journal.entries = journal.entries.slice(0, last + 1);
    writeFileSync(path.join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    await migrate(db, { migrationsFolder: folder, migrationsSchema: MIGRATIONS_SCHEMA });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
