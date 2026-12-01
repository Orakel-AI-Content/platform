import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { runMigrate } from './migrate.ts';

// O caminho com banco está em test/contract/migrate.contract.test.ts.
describe('runMigrate', () => {
  it('sai com 1 e cita a variável quando falta DATABASE_URL', async () => {
    const lines: string[] = [];
    const logger = pino({}, { write: (line: string) => lines.push(line) });
    expect(await runMigrate({}, logger)).toBe(1);
    expect(lines.join('')).toContain('DATABASE_URL');
  });
});
