// Entrypoint do motor: node src/bin/serve.ts. Única borda com process: valida o ambiente,
// sobe o servidor e encerra limpo no SIGTERM/SIGINT (o docker stop manda SIGTERM).
//
// Ambiente inválido (inclusive LLM_API_KEY ausente fora de fixture, ou DATABASE_URL ausente):
// sai com 1 e uma linha no log que cita a variável, nunca o valor. O pool do banco abre aqui e
// só conecta na primeira consulta (o boot não espera o Postgres); serve as consultas e o registro
// de execuções, e as migrações rodam antes, no generator-migrate. Os modelos do LLM (o padrão e o de cada receita) são resolvidos aqui, uma vez.
// Encerramento: server.close() para de aceitar conexões e espera as respostas em andamento;
// depois o pool fecha.
import type { Server } from 'node:http';
import pino, { type Logger } from 'pino';
import { createDb, createPool } from '../db/client.ts';
import { EnvError, parseEnv } from '../env.ts';
import { resolveModels } from '../llm/model.ts';
import { createGeneratorServer } from '../server.ts';

interface SignalSource {
  once(signal: NodeJS.Signals, listener: () => void): unknown;
}

export function createLogger(): Logger {
  return pino({
    name: 'generator',
    level: process.env.LOG_LEVEL ?? 'info',
    base: { service: 'generator' },
    redact: ['authorization', '*.authorization', 'token', '*.token', 'apiKey', '*.apiKey'],
  });
}

/** Resolve quando o primeiro SIGTERM/SIGINT chega e o servidor termina as respostas em curso. */
export function closeOnSignal(server: Server, logger: Logger, signals: SignalSource = process) {
  return new Promise<void>((resolve, reject) => {
    let closing = false;
    const close = (signal: NodeJS.Signals) => {
      if (closing) return;
      closing = true;
      logger.info({ signal }, 'encerrando o motor');
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    };
    signals.once('SIGTERM', () => close('SIGTERM'));
    signals.once('SIGINT', () => close('SIGINT'));
  });
}

export async function serve(
  env: NodeJS.ProcessEnv = process.env,
  logger: Logger = createLogger(),
): Promise<number> {
  let parsed;
  try {
    parsed = parseEnv(env);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    logger.fatal(error.message);
    return 1;
  }
  const models = resolveModels(parsed.LLM_MODEL, parsed.LLM_RECIPE_MODELS, parsed.LLM_API_KEY);
  const pool = createPool(parsed.DATABASE_URL, logger);
  const server = createGeneratorServer(parsed, models, createDb(pool), logger);
  const closed = closeOnSignal(server, logger);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(parsed.GENERATOR_PORT, resolve);
  });
  logger.info(
    {
      port: parsed.GENERATOR_PORT,
      version: parsed.GENERATOR_VERSION,
      model: models.default.id,
      recipeModels: parsed.LLM_RECIPE_MODELS,
    },
    'motor no ar',
  );
  await closed;
  await pool.end();
  logger.info('motor encerrado');
  return 0;
}

if (import.meta.main) process.exitCode = await serve();
