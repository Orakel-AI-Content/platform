import { baseConfig } from '@orakel/vitest-config';
import { defineConfig } from 'vitest/config';

// Contrato com Postgres (DATABASE_URL), no job de contrato do CI junto com o Backoffice. Cada
// teste usa um banco descartável próprio (test/contract/helpers.ts).
export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    include: ['test/contract/**/*.test.ts'],
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
});
