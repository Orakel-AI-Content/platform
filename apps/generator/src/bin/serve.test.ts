import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HealthSchema } from '@orakel/generator-contract';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { closeOnSignal } from './serve.ts';

const ENTRY = new URL('./serve.ts', import.meta.url).pathname;
const TOKEN = 'token-do-backoffice-para-o-motor-0001';
// O pool só conecta na primeira consulta, e estes testes não consultam: a URL só precisa ser válida.
const DATABASE_URL = 'postgres://orakel:senha-do-banco@127.0.0.1:1/orakel';
// Backoffice da leitura do publicado: o boot não o chama, só valida o endereço e o token.
const BACKOFFICE = {
  BACKOFFICE_URL: 'http://127.0.0.1:1',
  GENERATOR_TOKEN: 'token-do-motor-para-o-backoffice-0001',
};
// Armazenamento de mídia: o boot só valida as variáveis, não chama o S3.
const STORAGE = {
  S3_ENDPOINT: 'http://127.0.0.1:1',
  S3_ACCESS_KEY_ID: 'chave-do-motor',
  S3_SECRET_ACCESS_KEY: 'segredo-do-motor',
};
const silent = pino({ level: 'silent' });

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/**
 * Roda o entrypoint como processo filho, sem herdar o ambiente do teste. O armazenamento vem
 * sempre, a menos que o teste o tire (`S3_…: ''`).
 */
function start(env: Record<string, string>) {
  const child = spawn(process.execPath, [ENTRY], {
    env: { PATH: process.env.PATH ?? '', LOG_LEVEL: 'info', ...STORAGE, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exited = once(child, 'exit').then(([code]) => code as number | null);
  /** Espera a linha "motor no ar"; falha se o processo sair antes. */
  const ready = () =>
    new Promise<void>((resolve, reject) => {
      if (output.includes('motor no ar')) resolve();
      child.stdout.on('data', () => output.includes('motor no ar') && resolve());
      void exited.then(() => reject(new Error(`o motor saiu antes de subir: ${output}`)));
    });
  return { child, exited, ready, output: () => output };
}

// Cada teste sobe o entrypoint como processo filho (alguns, dois): o boot do .ts passa de 5 s
// no runner do CI disputado por outras tarefas do Turbo, então o limite é do describe inteiro.
describe('node src/bin/serve.ts', { timeout: 20_000 }, () => {
  it('sobe na porta configurada, responde a saúde e encerra com SIGTERM', async () => {
    const port = await freePort();
    const motor = start({
      GENERATOR_PORT: String(port),
      GENERATOR_VERSION: '9.9.9',
      GENERATOR_SERVICE_TOKEN: TOKEN,
      ...BACKOFFICE,
      DATABASE_URL,
      LLM_MODEL: 'fixture',
    });
    await motor.ready();

    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    expect(HealthSchema.parse(await res.json()).version).toBe('9.9.9');

    motor.child.kill('SIGTERM');
    expect(await motor.exited).toBe(0);
    expect(motor.output()).toContain('motor encerrado');
  });

  it('com o Postgres fora do ar, sobe, responde a saúde e a fila espera em segundo plano', async () => {
    const port = await freePort();
    const motor = start({
      GENERATOR_PORT: String(port),
      GENERATOR_SERVICE_TOKEN: TOKEN,
      ...BACKOFFICE,
      DATABASE_URL,
      LLM_MODEL: 'fixture',
    });
    await motor.ready();
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
    await expect.poll(() => motor.output()).toContain('fila do motor indisponível');

    motor.child.kill('SIGTERM');
    expect(await motor.exited).toBe(0);
    expect(motor.output()).toContain('motor encerrado');
    expect(motor.output()).not.toContain('senha-do-banco');
  });

  it('sem variável obrigatória, sai com código diferente de zero citando o nome, nunca o valor', async () => {
    const motor = start({ GENERATOR_SERVICE_TOKEN: 'valor-curto-secreto' });
    expect(await motor.exited).not.toBe(0);
    expect(motor.output()).toContain('GENERATOR_SERVICE_TOKEN');
    expect(motor.output()).not.toContain('valor-curto-secreto');

    const semToken = start({});
    expect(await semToken.exited).not.toBe(0);
    expect(semToken.output()).toContain('GENERATOR_SERVICE_TOKEN');
  });

  it('sem DATABASE_URL não sobe e cita o nome', async () => {
    const motor = start({ GENERATOR_SERVICE_TOKEN: TOKEN, ...BACKOFFICE, LLM_MODEL: 'fixture' });
    expect(await motor.exited).not.toBe(0);
    expect(motor.output()).toContain('DATABASE_URL');
  });

  it('sem a URL ou o token do Backoffice não sobe e cita o nome, nunca o valor', async () => {
    const base = { GENERATOR_SERVICE_TOKEN: TOKEN, DATABASE_URL, LLM_MODEL: 'fixture' };
    const semUrl = start({ ...base, GENERATOR_TOKEN: BACKOFFICE.GENERATOR_TOKEN });
    expect(await semUrl.exited).not.toBe(0);
    expect(semUrl.output()).toContain('BACKOFFICE_URL');
    expect(semUrl.output()).not.toContain(BACKOFFICE.GENERATOR_TOKEN);

    const tokenCurto = start({
      ...base,
      BACKOFFICE_URL: BACKOFFICE.BACKOFFICE_URL,
      GENERATOR_TOKEN: 'curto-secreto',
    });
    expect(await tokenCurto.exited).not.toBe(0);
    expect(tokenCurto.output()).toContain('GENERATOR_TOKEN');
    expect(tokenCurto.output()).not.toContain('curto-secreto');
  });

  it('loga o modelo padrão e o de cada receita ao subir', async () => {
    const motor = start({
      GENERATOR_PORT: String(await freePort()),
      GENERATOR_SERVICE_TOKEN: TOKEN,
      ...BACKOFFICE,
      DATABASE_URL,
      LLM_MODEL: 'fixture',
      LLM_RECIPE_MODELS: JSON.stringify({ example: 'fixture' }),
    });
    await motor.ready();
    const line = motor
      .output()
      .split('\n')
      .find((entry) => entry.includes('motor no ar'));
    expect(JSON.parse(line ?? '{}')).toMatchObject({
      model: 'fixture',
      recipeModels: { example: 'fixture' },
    });
    motor.child.kill('SIGTERM');
    expect(await motor.exited).toBe(0);
  });

  it('sem SENTRY_DSN, sobe com o rastreio desligado', async () => {
    const motor = start({
      GENERATOR_PORT: String(await freePort()),
      GENERATOR_SERVICE_TOKEN: TOKEN,
      ...BACKOFFICE,
      DATABASE_URL,
      LLM_MODEL: 'fixture',
      SENTRY_DSN: '',
    });
    await motor.ready();
    const line = motor
      .output()
      .split('\n')
      .find((entry) => entry.includes('motor no ar'));
    expect(JSON.parse(line ?? '{}')).toMatchObject({ sentry: false });
    motor.child.kill('SIGTERM');
    expect(await motor.exited).toBe(0);
  });

  it('com SENTRY_DSN, envia o erro inesperado do HTTP com part: generator e sem a mensagem', async () => {
    // Ingestão falsa do Sentry: guarda o corpo de cada envelope recebido.
    const envelopes: string[] = [];
    const ingest = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        envelopes.push(body);
        res.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((resolve) => ingest.listen(0, '127.0.0.1', resolve));
    const ingestPort = (ingest.address() as AddressInfo).port;
    const port = await freePort();
    const motor = start({
      GENERATOR_PORT: String(port),
      GENERATOR_SERVICE_TOKEN: TOKEN,
      ...BACKOFFICE,
      DATABASE_URL,
      LLM_MODEL: 'fixture',
      SENTRY_DSN: `http://chavepublica@127.0.0.1:${String(ingestPort)}/1`,
    });
    try {
      await motor.ready();
      // O banco está fora do ar: a consulta do andamento falha sem resposta prevista (500).
      const res = await fetch(`http://127.0.0.1:${port}/v1/productions/1?pauta=segredo`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(500);
      await expect.poll(() => envelopes.join('\n'), { timeout: 10_000 }).toContain('"exception"');
      const event = envelopes.join('\n');
      expect(event).toContain('"part":"generator"');
      expect(event).toContain('"route":"/v1/productions/1"');
      expect(event).toContain('mensagem omitida pelo motor');
      expect(event).not.toContain('segredo');
      expect(event).not.toContain('senha-do-banco');
    } finally {
      motor.child.kill('SIGTERM');
      await motor.exited;
      await new Promise((resolve) => ingest.close(resolve));
    }
  });

  it('com LLM_RECIPE_MODELS inválida, não sobe e cita o nome, nunca o valor', async () => {
    const motor = start({
      GENERATOR_SERVICE_TOKEN: TOKEN,
      ...BACKOFFICE,
      DATABASE_URL,
      LLM_MODEL: 'fixture',
      LLM_RECIPE_MODELS: JSON.stringify({ 'receita-sigilosa': 'fixture' }),
    });
    expect(await motor.exited).not.toBe(0);
    expect(motor.output()).toContain('LLM_RECIPE_MODELS');
    expect(motor.output()).not.toContain('sigilosa');
    expect(motor.output()).not.toContain('motor no ar');
  });

  it('com LLM_MODEL=fixture e uma receita na Anthropic, sem LLM_API_KEY não sobe', async () => {
    const motor = start({
      GENERATOR_SERVICE_TOKEN: TOKEN,
      ...BACKOFFICE,
      DATABASE_URL,
      LLM_MODEL: 'fixture',
      LLM_RECIPE_MODELS: JSON.stringify({ example: 'anthropic:claude-haiku-5-5' }),
    });
    expect(await motor.exited).not.toBe(0);
    expect(motor.output()).toContain('LLM_API_KEY');
    expect(motor.output()).not.toContain('motor no ar');
  });

  it('fora de fixture, sem LLM_API_KEY não sobe', async () => {
    const motor = start({
      GENERATOR_SERVICE_TOKEN: TOKEN,
      LLM_MODEL: 'anthropic:claude-haiku-5-5',
      ANTHROPIC_API_KEY: 'chave-do-processo-ignorada',
    });
    expect(await motor.exited).not.toBe(0);
    expect(motor.output()).toContain('LLM_API_KEY');
    expect(motor.output()).not.toContain('motor no ar');
    expect(motor.output()).not.toContain('chave-do-processo-ignorada');
  });

  it('com imagem pelo OpenRouter e sem OPENROUTER_API_KEY não sobe, e a IMAGE_API_KEY não a substitui', async () => {
    const motor = start({
      GENERATOR_SERVICE_TOKEN: TOKEN,
      DATABASE_URL,
      ...BACKOFFICE,
      LLM_MODEL: 'fixture',
      IMAGE_MODEL: 'openrouter:google/gemini-imagem-de-teste-1.0',
      IMAGE_API_KEY: 'chave-do-google-que-nao-serve-aqui',
    });
    expect(await motor.exited).not.toBe(0);
    expect(motor.output()).toContain('OPENROUTER_API_KEY');
    expect(motor.output()).not.toContain('motor no ar');
    expect(motor.output()).not.toContain('chave-do-google-que-nao-serve-aqui');
  });
});

describe('closeOnSignal', () => {
  it('no SIGTERM, deixa terminar a resposta em andamento antes de fechar', async () => {
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    const server: Server = createServer((_, res) => {
      started();
      setTimeout(() => res.end('pronto'), 150);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const signals = new EventEmitter();
    const closed = closeOnSignal(server, silent, { signals });
    const response = fetch(`http://127.0.0.1:${port}/lento`).then((res) => res.text());
    await inFlight;
    signals.emit('SIGTERM');

    expect(await response).toBe('pronto');
    await closed;
    expect(server.listening).toBe(false);
  });

  it('no SIGTERM, para a fila antes de fechar o servidor', async () => {
    const server: Server = createServer((_, res) => res.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const order: string[] = [];
    server.on('close', () => order.push('servidor'));

    const signals = new EventEmitter();
    const closed = closeOnSignal(server, silent, {
      signals,
      beforeClose: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(server.listening).toBe(true);
        order.push('fila');
      },
    });
    signals.emit('SIGTERM');

    await closed;
    expect(order).toEqual(['fila', 'servidor']);
  });
});
