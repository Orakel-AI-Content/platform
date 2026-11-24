// Temporário (#956): variantes de pool, workers e isolamento sobre o config do Backoffice.
import base from './vitest.config';

const e = process.env;

export default {
  ...base,
  test: {
    ...base.test,
    ...(e.X_POOL ? { pool: e.X_POOL } : {}),
    ...(e.X_WORKERS ? { maxWorkers: Number(e.X_WORKERS) } : {}),
  },
};
