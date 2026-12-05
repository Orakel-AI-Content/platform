import { count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { generationPaces, pendingChanges, sites } from '../../src/db/schema/index.ts';
import { readFixture } from '../../src/bin/seed.ts';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import {
  DEFAULT_PACE,
  getPace,
  savePace,
  setPaused,
  type PaceInput,
} from '../../src/domain/briefs/pace.ts';
import { EXPORTED_TABLES } from '../../src/domain/pending-changes/record.ts';
import { createSite } from '../../src/domain/sites/sites.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

let db: Db;
let close: () => Promise<void>;

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };
const nobody: Actor = { email: 'ninguem@exemplo.com', roles: [] };

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  for (const siteId of ['exemplo-a', 'exemplo-b']) {
    const line = (await readFixture(siteId)).find((l) => l.type === 'config');
    if (line?.type !== 'config') throw new Error('fixture sem config');
    await db.transaction((tx) => createSite(tx, SYSTEM_ACTOR, line.data));
  }
  await db.delete(pendingChanges);
  await db.execute(sql`delete from graphile_worker._private_jobs`);
});

const save = (siteId: string, input: PaceInput, actor: Actor = editor) =>
  db.transaction((tx) => savePace(tx, actor, siteId, input));
const pause = (siteId: string, paused: boolean, actor: Actor = editor) =>
  db.transaction((tx) => setPaused(tx, actor, siteId, paused));
const read = async (siteId: string) => {
  const result = await getPace(db, editor, siteId);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
};
const siteState = async (siteId: string) => {
  const [row] = await db.select({ state: sites.state }).from(sites).where(eq(sites.id, siteId));
  return row?.state;
};
const totals = async () => {
  const [pending] = await db.select({ total: count() }).from(pendingChanges);
  const jobs = await db.execute<{ total: number }>(
    sql`select count(*)::int as total from graphile_worker._private_jobs`,
  );
  return { pending: pending?.total, jobs: jobs.rows[0]?.total };
};

describe('ritmo da geração diária', () => {
  it('site sem linha gravada vale ativa, 1 por dia e teto 5', async () => {
    expect(await read('exemplo-a')).toEqual({
      dailyCount: 1,
      reviewQueueLimit: 5,
      paused: false,
      updatedBy: null,
      updatedAt: null,
    });
    expect(DEFAULT_PACE).toEqual({ dailyCount: 1, reviewQueueLimit: 5, paused: false });
  });

  it('gravar quantidade e teto persiste e a leitura seguinte devolve os valores novos', async () => {
    expect(await save('exemplo-a', { dailyCount: 3, reviewQueueLimit: 10 })).toMatchObject({
      ok: true,
    });
    expect(await read('exemplo-a')).toMatchObject({
      dailyCount: 3,
      reviewQueueLimit: 10,
      paused: false,
      updatedBy: 'editor@exemplo.com',
    });

    expect(await save('exemplo-a', { dailyCount: 0, reviewQueueLimit: 2 })).toMatchObject({
      ok: true,
    });
    expect(await read('exemplo-a')).toMatchObject({ dailyCount: 0, reviewQueueLimit: 2 });
    // Cada site tem o seu ritmo.
    expect(await read('exemplo-b')).toMatchObject(DEFAULT_PACE);
  });

  it('pausar e retomar persistem, mantêm quantidade e teto e não alteram sites.state', async () => {
    const before = await siteState('exemplo-a');

    // Sem linha, pausar herda os padrões nos outros campos.
    expect(await pause('exemplo-a', true)).toMatchObject({ ok: true });
    expect(await read('exemplo-a')).toMatchObject({ ...DEFAULT_PACE, paused: true });

    await save('exemplo-a', { dailyCount: 4, reviewQueueLimit: 8 });
    expect(await read('exemplo-a')).toMatchObject({
      dailyCount: 4,
      reviewQueueLimit: 8,
      paused: true,
    });

    expect(await pause('exemplo-a', false)).toMatchObject({ ok: true });
    expect(await read('exemplo-a')).toMatchObject({
      dailyCount: 4,
      reviewQueueLimit: 8,
      paused: false,
    });
    expect(await siteState('exemplo-a')).toBe(before);
  });

  it('recusa quantidade ou teto negativo ou não inteiro, sem gravar', async () => {
    for (const input of [
      { dailyCount: -1, reviewQueueLimit: 5 },
      { dailyCount: 1, reviewQueueLimit: -1 },
      { dailyCount: 1.5, reviewQueueLimit: 5 },
      { dailyCount: 1, reviewQueueLimit: 2.5 },
    ]) {
      const result = await save('exemplo-a', input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.issues.length).toBeGreaterThan(0);
    }
    expect(await db.select().from(generationPaces)).toEqual([]);
  });

  it('o banco também recusa valor negativo', async () => {
    await expect(
      db
        .insert(generationPaces)
        .values({ siteId: 'exemplo-a', dailyCount: -1, updatedBy: 'x@exemplo.com' }),
    ).rejects.toThrow();
  });

  it('recusa site inexistente', async () => {
    expect(await save('nao-existe', { dailyCount: 1, reviewQueueLimit: 5 })).toMatchObject({
      ok: false,
      issues: [{ code: 'site.not_found' }],
    });
    expect(await pause('nao-existe', true)).toMatchObject({
      ok: false,
      issues: [{ code: 'site.not_found' }],
    });
  });

  it('ator sem content.write não grava; ator sem site.read não lê', async () => {
    expect(await save('exemplo-a', { dailyCount: 2, reviewQueueLimit: 5 }, revisor)).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    expect(await pause('exemplo-a', true, revisor)).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
    expect(await db.select().from(generationPaces)).toEqual([]);
    expect(await getPace(db, nobody, 'exemplo-a')).toMatchObject({
      ok: false,
      issues: [{ code: 'forbidden' }],
    });
  });

  it('não registra mudança pendente nem agenda build, e a tabela não vai para o site', async () => {
    await save('exemplo-a', { dailyCount: 2, reviewQueueLimit: 5 });
    await pause('exemplo-a', true);
    await pause('exemplo-a', false);
    expect(await totals()).toEqual({ pending: 0, jobs: 0 });
    expect(EXPORTED_TABLES).not.toContain('generationPaces');
  });
});
