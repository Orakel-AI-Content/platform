import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../src/db/client.ts';
import { sentryAlertState } from '../../src/db/schema/index.ts';
import { LEGACY_SENTRY_ALERT_STATE_ID } from '../../src/db/schema/alerts.ts';
import { readAlertMark, writeAlertMark } from '../../src/domain/alerts/mark.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(() => resetDatabase(db));

describe('marca do aviso de erros no Slack (platform#993, #1089)', () => {
  it('sem linha não há marca; gravar cria e depois atualiza a mesma linha', async () => {
    expect(await readAlertMark(db, 'backoffice')).toBeUndefined();

    const first = new Date('2026-11-30T12:00:00Z');
    await writeAlertMark(db, 'backoffice', first);
    expect(await readAlertMark(db, 'backoffice')).toEqual(first);

    const second = new Date('2026-11-30T12:05:00Z');
    await writeAlertMark(db, 'backoffice', second);
    expect(await readAlertMark(db, 'backoffice')).toEqual(second);
  });

  it('cada projeto tem a sua marca: gravar a de um não mexe na do outro', async () => {
    const backoffice = new Date('2026-11-30T12:00:00Z');
    const generator = new Date('2026-11-30T13:00:00Z');
    await writeAlertMark(db, 'backoffice', backoffice);
    await writeAlertMark(db, 'generator', generator);
    await writeAlertMark(db, 'generator', new Date('2026-11-30T13:05:00Z'));

    expect(await readAlertMark(db, 'backoffice')).toEqual(backoffice);
    expect(await readAlertMark(db, 'generator')).toEqual(new Date('2026-11-30T13:05:00Z'));
  });

  it('a marca de antes da lista é herdada só por quem pede, uma vez', async () => {
    const legacy = new Date('2026-11-29T08:00:00Z');
    await db
      .insert(sentryAlertState)
      .values({ id: LEGACY_SENTRY_ALERT_STATE_ID, noticedUntil: legacy });

    expect(await readAlertMark(db, 'generator')).toBeUndefined();
    expect(await readAlertMark(db, 'backoffice', { adoptLegacy: true })).toEqual(legacy);
    expect(await readAlertMark(db, 'backoffice')).toEqual(legacy);
    expect(await readAlertMark(db, 'outro', { adoptLegacy: true })).toBeUndefined();
    const ids = await db.select({ id: sentryAlertState.id }).from(sentryAlertState);
    expect(ids).toEqual([{ id: 'backoffice' }]);
  });

  it('quem já tem marca não toca na de antes da lista', async () => {
    const own = new Date('2026-11-30T12:00:00Z');
    await db.insert(sentryAlertState).values([
      { id: LEGACY_SENTRY_ALERT_STATE_ID, noticedUntil: new Date('2026-11-29T08:00:00Z') },
      { id: 'backoffice', noticedUntil: own },
    ]);
    expect(await readAlertMark(db, 'backoffice', { adoptLegacy: true })).toEqual(own);
  });
});
