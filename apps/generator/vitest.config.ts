import { baseConfig } from '@orakel/vitest-config';
import { defineConfig } from 'vitest/config';

// Servidor real em porta efêmera e o processo do bin/serve.ts como filho; sem rede externa.
// Os testes com Postgres ficam no test:contract (vitest.contract.config.ts).
export default defineConfig({
  ...baseConfig,
  test: { ...baseConfig.test, include: ['src/**/*.test.ts'] },
});
