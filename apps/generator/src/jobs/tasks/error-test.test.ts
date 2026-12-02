import type { JobHelpers } from 'graphile-worker';
import { describe, expect, it } from 'vitest';

import { FixedMessageError } from '../../sentry.ts';
import { createErrorTestTask, ERROR_TEST_MESSAGE } from './error-test.ts';

describe('createErrorTestTask', () => {
  it('rejeita com o erro de mensagem fixa de diagnóstico', async () => {
    const run = createErrorTestTask()({}, {} as JobHelpers);
    await expect(run).rejects.toBeInstanceOf(FixedMessageError);
    await expect(run).rejects.toThrow(ERROR_TEST_MESSAGE);
  });
});
