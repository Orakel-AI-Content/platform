import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { Logger } from 'pino';

import * as schema from './schema.ts';

/**
 * Pool do motor. Conexão ociosa que cai (reinício do Postgres) não derruba o processo: o pool
 * reconecta e o erro vai para o log.
 */
export function createPool(connectionString: string, logger: Logger): pg.Pool {
  const pool = new pg.Pool({ connectionString, max: 10 });
  pool.on('error', (error) => {
    logger.error({ err: error }, 'erro numa conexão ociosa do pool');
  });
  return pool;
}

export function createDb(pool: pg.Pool) {
  return drizzle(pool, { schema, casing: 'snake_case' });
}

export type Db = ReturnType<typeof createDb>;
