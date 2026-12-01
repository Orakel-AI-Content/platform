import type { JobHelpers } from 'graphile-worker';
import { describe, expect, it } from 'vitest';

import { createErrorTestTask, errorTestMessage } from './error-test.ts';

describe('createErrorTestTask', () => {
  it.each(['worker', 'build-runner'] as const)(
    'a task de %s falha com a mensagem de diagnóstico da parte',
    async (part) => {
      const task = createErrorTestTask(part);

      await expect(task({}, {} as JobHelpers)).rejects.toThrow(errorTestMessage(part));
      expect(errorTestMessage(part)).toContain('teste de diagnóstico');
      expect(errorTestMessage(part)).toContain(`(${part})`);
    },
  );
});
