import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ErrorResponseSchema, SettingsResponseSchema } from '@orakel/generator-contract';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { migrateGenerator } from '../../src/bin/migrate.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { settings } from '../../src/db/schema.ts';
import { DEFAULT_LLM_MODEL } from '../../src/env.ts';
import { imageProviderAvailability, providerAvailability } from '../../src/llm/catalog.ts';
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
const OPENROUTER_KEY = 'sk-or-chave-que-nunca-pode-vazar';
const UNPRICED = 'anthropic:claude-sonnet-5-5';
const IMAGE_MODEL = 'google:gemini-nano-banana-2.1';
const INSTALLATION_IMAGE = { origin: 'installation', provider: 'google', model: IMAGE_MODEL };
const image = { provider: 'openrouter', model: 'openrouter:black-forest-labs/flux-3-1-image' };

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
        installation: {
          defaultModel: DEFAULT_LLM_MODEL,
          recipeModels: {},
          imageModel: IMAGE_MODEL,
        },
        availability: providerAvailability({ anthropic: API_KEY }),
        // Só o OpenRouter tem chave de imagem: o Google fica indisponível.
        imageAvailability: imageProviderAvailability({ openrouter: OPENROUTER_KEY }),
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
      image: INSTALLATION_IMAGE,
    });
  });

  it('grava a escolha de imagem nas colunas dela e a devolve como salva', async () => {
    const saved = await call('PUT', { ...first, image });
    expect(saved.status).toBe(200);
    expect(SettingsResponseSchema.parse(saved.body).current).toMatchObject({
      origin: 'saved',
      image: { origin: 'saved', ...image },
      savedBy: first.savedBy,
    });
    const rows = await db.select().from(settings);
    expect(rows[0]).toMatchObject({ imageProvider: image.provider, imageModel: image.model });
    expect(await createSettingsStore(db).read()).toMatchObject({ image });
  });

  it('o pedido sem imagem não apaga a escolha de imagem já salva', async () => {
    await call('PUT', { ...first, image });
    const again = await call('PUT', second);
    expect(again.status).toBe(200);
    expect(SettingsResponseSchema.parse(again.body).current).toMatchObject({
      ...second,
      image: { origin: 'saved', ...image },
    });
    const rows = await db.select().from(settings);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ imageProvider: image.provider, imageModel: image.model });
  });

  it('a linha gravada antes da escolha de imagem é lida e cai no IMAGE_MODEL da instalação', async () => {
    // Como a migração 0003 a deixava: sem as colunas de imagem no INSERT.
    await temp.pool.query(
      `insert into generator.settings (provider, default_model, recipe_models, saved_by, saved_at)
       values ('anthropic', $1, '{}', 'antiga@exemplo.com', now())`,
      [DEFAULT_LLM_MODEL],
    );
    expect(await createSettingsStore(db).read()).toMatchObject({ image: null });
    const read = await call('GET');
    expect(read.status).toBe(200);
    expect(SettingsResponseSchema.parse(read.body).current).toMatchObject({
      origin: 'saved',
      savedBy: 'antiga@exemplo.com',
      image: INSTALLATION_IMAGE,
    });
  });

  it('as colunas de imagem só aceitam provedor da lista e as duas juntas', async () => {
    const insert = (provider: string | null, model: string | null) =>
      temp.pool.query(
        `insert into generator.settings
           (provider, default_model, recipe_models, image_provider, image_model, saved_by, saved_at)
         values ('anthropic', 'anthropic:x', '{}', $1, $2, 'a@exemplo.com', now())`,
        [provider, model],
      );
    await expect(insert('fixture', 'fixture')).rejects.toThrow(/settings_image_provider_check/);
    await expect(insert('google', null)).rejects.toThrow(/settings_image_pair_check/);
    await expect(insert(null, IMAGE_MODEL)).rejects.toThrow(/settings_image_pair_check/);
  });

  it('escolha de imagem recusada não grava nem altera a linha existente', async () => {
    await call('PUT', { ...first, image });
    for (const refusedImage of [
      { provider: 'google', model: IMAGE_MODEL },
      { provider: 'openrouter', model: 'openrouter:modelo/fora-da-lista' },
    ]) {
      const refused = await call('PUT', { ...second, image: refusedImage });
      expect(refused.status).toBe(400);
      const { error } = ErrorResponseSchema.parse(refused.body);
      expect(error.code).toBe('bad_request');
      expect(error.message).not.toContain(refusedImage.model);
    }
    const rows = await db.select().from(settings);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...first, imageModel: image.model });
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
    await call('PUT', { ...second, image });
    const { rows } = await temp.pool.query('select * from generator.settings');
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain(API_KEY);
    expect(stored).not.toContain(OPENROUTER_KEY);
    expect(stored).not.toContain(TOKEN);
  });
});
