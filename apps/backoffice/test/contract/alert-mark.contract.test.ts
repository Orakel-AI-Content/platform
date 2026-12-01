import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { readAlertMark, writeAlertMark } from '../../src/domain/alerts/mark.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(() => resetDatabase(db));

describe('marca do aviso de erros no Slack (platform#993)', () => {
  it('sem linha não há marca; gravar cria e depois atualiza a mesma linha', async () => {
    expect(await readAlertMark(db)).toBeUndefined();

    const first = new Date('2026-11-30T12:00:00Z');
    await writeAlertMark(db, first);
    expect(await readAlertMark(db)).toEqual(first);

    const second = new Date('2026-11-30T12:05:00Z');
    await writeAlertMark(db, second);
    expect(await readAlertMark(db)).toEqual(second);
  });
});
