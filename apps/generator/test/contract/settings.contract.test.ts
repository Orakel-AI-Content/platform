import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ErrorResponseSchema, SettingsResponseSchema } from '@orakel/generator-contract';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { settings } from '../../src/db/schema.ts';
import { DEFAULT_LLM_MODEL } from '../../src/env.ts';
import { providerAvailability } from '../../src/llm/catalog.ts';
import { resolveModel, singleModel } from '../../src/llm/model.ts';
import { exampleRecipe } from '../../src/recipes/example.ts';
import { SETTINGS_PATH } from '../../src/routes/settings.ts';
import { createGeneratorServer } from '../../src/server.ts';
import { createSettingsStore } from '../../src/settings.ts';
import { createTempDatabase, type TempDatabase } from './helpers.ts';

// Configuração do provedor de IA (platform#1251) no Postgres de verdade: a linha única de
// generator.settings, pelo armazenamento e pelas rotas.

const TOKEN = 'token-do-backoffice-para-o-motor-0001';
const API_KEY = 'sk-ant-chave-que-nunca-pode-vazar';
const UNPRICED = 'anthropic:claude-sonnet-5-5';

let temp: TempDatabase;
let db: Db;
let server: Server;
let base: string;

beforeAll(async () => {
  temp = await createTempDatabase();
  db = createDb(temp.pool);
  await migrateGenerator(db);
  server = createGeneratorServer(
    {
      GENERATOR_VERSION: '1.2.3',
      GENERATOR_SERVICE_TOKEN: TOKEN,
      GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
      PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
    },
    singleModel(resolveModel('fixture')),
    db,
    undefined,
    {
      settings: {
        installation: { defaultModel: DEFAULT_LLM_MODEL, recipeModels: {} },
        availability: providerAvailability({ anthropic: API_KEY }),
      },
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await temp.drop();
});
beforeEach(async () => {
  await db.delete(settings);
});

async function call(method: 'GET' | 'PUT', body?: unknown) {
  const res = await fetch(`${base}${SETTINGS_PATH}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json() };
}

const first = {
  provider: 'anthropic',
  defaultModel: DEFAULT_LLM_MODEL,
  recipeModels: {},
  savedBy: 'primeira@exemplo.com',
};
const second = {
  provider: 'anthropic',
  defaultModel: UNPRICED,
  recipeModels: { [exampleRecipe.id]: DEFAULT_LLM_MODEL },
  savedBy: 'segunda@exemplo.com',
};

describe('generator.settings', () => {
  it('a tabela fica no schema generator e só aceita a linha de chave 1', async () => {
    const { rows } = await temp.pool.query<{ table_schema: string }>(
      `select table_schema from information_schema.tables where table_name = 'settings'`,
    );
    expect(rows).toEqual([{ table_schema: 'generator' }]);
    await expect(
      temp.pool.query(
        `insert into generator.settings (id, provider, default_model, recipe_models, saved_by, saved_at)
         values (2, 'anthropic', 'anthropic:x', '{}', 'a@exemplo.com', now())`,
      ),
    ).rejects.toThrow(/settings_single_row_check/);
    await expect(
      temp.pool.query(
        `insert into generator.settings (provider, default_model, recipe_models, saved_by, saved_at)
         values ('fixture', 'fixture', '{}', 'a@exemplo.com', now())`,
      ),
    ).rejects.toThrow(/settings_provider_check/);
  });

  it('sem linha, o armazenamento devolve null e a rota, a instalação', async () => {
    expect(await createSettingsStore(db).read()).toBeNull();
    const read = await call('GET');
    expect(read.status).toBe(200);
    expect(SettingsResponseSchema.parse(read.body).current).toEqual({
      origin: 'installation',
      provider: 'anthropic',
      defaultModel: DEFAULT_LLM_MODEL,
      recipeModels: {},
    });
  });

  it('duas gravações deixam uma linha só, com a escolha, o autor e a data da segunda', async () => {
    const one = await call('PUT', first);
    expect(one.status).toBe(200);
    const two = await call('PUT', second);
    expect(two.status).toBe(200);
    const saved = SettingsResponseSchema.parse(two.body).current;
    expect(saved).toMatchObject({ origin: 'saved', ...second });

    const rows = await db.select().from(settings);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 1, ...second });
    const firstAt = SettingsResponseSchema.parse(one.body).current;
    if (saved.origin !== 'saved' || firstAt.origin !== 'saved') throw new Error('esperava salva');
    expect(rows[0]?.savedAt.toISOString()).toBe(saved.savedAt);
    expect(Date.parse(saved.savedAt)).toBeGreaterThanOrEqual(Date.parse(firstAt.savedAt));

    const read = await call('GET');
    expect(SettingsResponseSchema.parse(read.body).current).toEqual(saved);
  });

  it('escolha recusada não grava nem altera a linha existente', async () => {
    await call('PUT', first);
    for (const body of [
      { ...second, provider: 'openai' },
      { ...second, defaultModel: 'anthropic:modelo-inexistente' },
      { ...second, recipeModels: { 'receita-inexistente': DEFAULT_LLM_MODEL } },
    ]) {
      const refused = await call('PUT', body);
      expect(refused.status).toBe(400);
      expect(ErrorResponseSchema.parse(refused.body).error.code).toBe('bad_request');
    }
    const rows = await db.select().from(settings);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject(first);
  });

  it('a linha gravada não tem a chave do provedor nem o token de serviço', async () => {
    await call('PUT', second);
    const { rows } = await temp.pool.query('select * from generator.settings');
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain(API_KEY);
    expect(stored).not.toContain(TOKEN);
  });
});
