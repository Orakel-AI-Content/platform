import type { JobHelpers } from 'graphile-worker';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { generatorTasks } from './task-list.ts';
import { PROBE_TASK } from './tasks/probe.ts';

describe('generatorTasks', () => {
  it('registra a sonda, que só loga o job executado', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    const tasks = generatorTasks({ logger });

    expect(Object.keys(tasks)).toEqual([PROBE_TASK]);
    await tasks[PROBE_TASK]?.({}, { job: { id: '42' } } as unknown as JobHelpers);

    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ jobId: '42', msg: 'sonda executada' });
  });
});
