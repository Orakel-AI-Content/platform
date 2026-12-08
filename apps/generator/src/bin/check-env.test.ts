import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { DatabaseEnvSchema, EnvSchema } from '../env.ts';
import { checkEnv, EXIT_INVALID, EXIT_OK, EXIT_USAGE, SERVICE_SCHEMAS } from './check-env.ts';

// Ambiente de produção: modelo real, chave e credencial do Backoffice.
const generator = {
  GENERATOR_VERSION: 'abc123',
  GENERATOR_SERVICE_TOKEN: 's'.repeat(32),
  BACKOFFICE_URL: 'http://backoffice-web:3000',
  GENERATOR_TOKEN: 'g'.repeat(32),
  DATABASE_URL: 'postgres://orakel:senha-do-banco@postgres:5432/orakel',
  LLM_MODEL: 'anthropic:claude-haiku-5-5',
  LLM_API_KEY: 'sk-ant-chave-do-motor-de-teste',
  S3_ENDPOINT: 'https://conta.r2.cloudflarestorage.com',
  S3_ACCESS_KEY_ID: 'chave-de-acesso-do-motor',
  S3_SECRET_ACCESS_KEY: 'segredo-do-armazenamento-do-motor',
};

describe('checkEnv: ambiente do motor com o schema do boot', () => {
  it('o motor aplica o schema do próprio boot', () => {
    expect(SERVICE_SCHEMAS).toEqual({
      'generator-migrate': [DatabaseEnvSchema],
      generator: [EnvSchema],
    });
  });

  it('ambiente completo passa', () => {
    expect(checkEnv('generator', generator)).toEqual({ kind: 'ok' });
  });

  it('passa sem as chaves da OpenAI e do OpenRouter, ausentes ou vazias, e com elas', () => {
    expect(
      checkEnv('generator', { ...generator, OPENAI_API_KEY: '', OPENROUTER_API_KEY: '' }),
    ).toEqual({ kind: 'ok' });
    expect(
      checkEnv('generator', {
        ...generator,
        OPENAI_API_KEY: 'sk-chave-da-openai-de-teste',
        OPENROUTER_API_KEY: 'sk-or-chave-do-openrouter-de-teste',
      }),
    ).toEqual({ kind: 'ok' });
  });

  it('imagem pelo OpenRouter sem a chave: nomeia OPENROUTER_API_KEY, sem valor nenhum', () => {
    const source = {
      ...generator,
      IMAGE_MODEL: 'openrouter:google/gemini-imagem-de-teste-1.0',
      OPENROUTER_API_KEY: '',
    };
    const result = checkEnv('generator', source);
    expect(result.kind).toBe('invalid');
    const lines = result.kind === 'invalid' ? result.lines.join('\n') : '';
    expect(lines).toMatch(/^- OPENROUTER_API_KEY: /m);
    expect(lines).not.toContain('gemini-imagem-de-teste');
    expect(
      checkEnv('generator', {
        ...source,
        OPENROUTER_API_KEY: 'sk-or-chave-do-openrouter-de-teste',
      }),
    ).toEqual({ kind: 'ok' });
  });

  it('fixture dispensa a chave do provedor', () => {
    expect(
      checkEnv('generator', { ...generator, LLM_MODEL: 'fixture', LLM_API_KEY: undefined }),
    ).toEqual({ kind: 'ok' });
  });

  const linesOf = (source: Record<string, string | undefined>) => {
    const result = checkEnv('generator', source);
    return result.kind === 'invalid' ? result.lines.join('\n') : result.kind;
  };

  it('nomeia a credencial do Backoffice que falta', () => {
    expect(linesOf({ ...generator, GENERATOR_SERVICE_TOKEN: undefined })).toMatch(
      /^- GENERATOR_SERVICE_TOKEN: /,
    );
  });

  it('nomeia o limite de tentativas inválido', () => {
    expect(linesOf({ ...generator, PRODUCTION_STAGE_MAX_ATTEMPTS: 'tres' })).toMatch(
      /^- PRODUCTION_STAGE_MAX_ATTEMPTS: /,
    );
  });

  it.each(['BACKOFFICE_URL', 'GENERATOR_TOKEN'])(
    'nomeia %s ausente ou vazia (acesso ao Backoffice), sem o valor das outras',
    (name) => {
      for (const value of [undefined, '']) {
        const lines = linesOf({ ...generator, [name]: value });
        expect(lines).toMatch(new RegExp(`^- ${name}: `));
        expect(lines).not.toContain(generator.GENERATOR_TOKEN);
      }
    },
  );

  it('sem as variáveis do armazenamento, nomeia as três, sem o valor das outras', () => {
    for (const value of [undefined, '']) {
      const result = checkEnv('generator', {
        ...generator,
        S3_ENDPOINT: value,
        S3_ACCESS_KEY_ID: value,
        S3_SECRET_ACCESS_KEY: value,
      });
      expect(result).toEqual({
        kind: 'invalid',
        lines: [
          expect.stringMatching(/^- S3_ENDPOINT: /),
          expect.stringMatching(/^- S3_ACCESS_KEY_ID: /),
          expect.stringMatching(/^- S3_SECRET_ACCESS_KEY: /),
        ],
      });
    }
    const onlySecret = linesOf({ ...generator, S3_SECRET_ACCESS_KEY: '' });
    expect(onlySecret).toMatch(/^- S3_SECRET_ACCESS_KEY: /);
    expect(onlySecret).not.toContain(generator.S3_ACCESS_KEY_ID);
  });

  // O vazio é o que o compose repassa para uma variável não definida.
  it.each(['generator', 'generator-migrate'])(
    '%s: DATABASE_URL ausente ou vazia é nomeada',
    (service) => {
      for (const url of [undefined, '']) {
        expect(checkEnv(service, { ...generator, DATABASE_URL: url })).toEqual({
          kind: 'invalid',
          lines: [expect.stringMatching(/^- DATABASE_URL: /)],
        });
      }
    },
  );

  it('generator-migrate só exige a DATABASE_URL', () => {
    expect(checkEnv('generator-migrate', { DATABASE_URL: generator.DATABASE_URL })).toEqual({
      kind: 'ok',
    });
  });

  it('nomeia o teto de produções simultâneas inválido', () => {
    expect(linesOf({ ...generator, GENERATOR_MAX_RUNNING_PRODUCTIONS: '0' })).toMatch(
      /^- GENERATOR_MAX_RUNNING_PRODUCTIONS: /,
    );
  });

  it('nomeia o webhook do Slack inválido, sem repetir o valor', () => {
    const lines = linesOf({ ...generator, SLACK_WEBHOOK_URL: 'http://hooks.slack.com/segredo' });
    expect(lines).toMatch(/^- SLACK_WEBHOOK_URL: /);
    expect(lines).not.toContain('segredo');
  });

  it('sem o webhook do Slack, o ambiente passa', () => {
    expect(checkEnv('generator', { ...generator, SLACK_WEBHOOK_URL: '' })).toEqual({ kind: 'ok' });
  });

  it('fora de fixture, a chave vazia conta como ausente', () => {
    expect(linesOf({ ...generator, LLM_API_KEY: '' })).toMatch(/^- LLM_API_KEY: /);
  });

  // platform#1020: a regra da chave cruza variáveis e roda mesmo com outro campo inválido. Sem o
  // `when`, um campo ausente (issue que aborta, ao contrário de `min`) a fazia ser pulada.
  it.each([
    ['ausente', undefined],
    ['curta', 'curto'],
  ])('lista numa rodada a credencial %s e a chave que falta', (_, token) => {
    expect(
      checkEnv('generator', { ...generator, GENERATOR_SERVICE_TOKEN: token, LLM_API_KEY: '' }),
    ).toEqual({
      kind: 'invalid',
      lines: [
        expect.stringMatching(/^- GENERATOR_SERVICE_TOKEN: /),
        expect.stringMatching(/^- LLM_API_KEY: /),
      ],
    });
  });

  it('com o modelo inválido, só o modelo, sem acusar a chave pela regra cruzada', () => {
    expect(checkEnv('generator', { ...generator, LLM_MODEL: 'gpt', LLM_API_KEY: '' })).toEqual({
      kind: 'invalid',
      lines: [expect.stringMatching(/^- LLM_MODEL: /)],
    });
  });

  it('com receita inexistente no LLM_RECIPE_MODELS, cita a variável e não o valor', () => {
    const result = checkEnv('generator', {
      ...generator,
      LLM_RECIPE_MODELS: JSON.stringify({ 'receita-sigilosa': 'fixture' }),
    });
    expect(result).toEqual({
      kind: 'invalid',
      lines: [expect.stringMatching(/^- LLM_RECIPE_MODELS: /)],
    });
    expect(JSON.stringify(result)).not.toContain('sigilosa');
  });

  it('com o teto de custo inválido, cita a variável e não o valor', () => {
    const result = checkEnv('generator', {
      ...generator,
      PRODUCTION_COST_CEILING_USD: 'teto-nao-numerico',
    });
    expect(result).toEqual({
      kind: 'invalid',
      lines: [expect.stringMatching(/^- PRODUCTION_COST_CEILING_USD: /)],
    });
    expect(JSON.stringify(result)).not.toContain('teto-nao-numerico');
  });

  it('com LLM_MODEL=fixture e uma receita na Anthropic, sem a chave, acusa a chave', () => {
    expect(
      checkEnv('generator', {
        ...generator,
        LLM_MODEL: 'fixture',
        LLM_RECIPE_MODELS: JSON.stringify({ example: 'anthropic:claude-haiku-5-5' }),
        LLM_API_KEY: undefined,
      }),
    ).toEqual({ kind: 'invalid', lines: [expect.stringMatching(/^- LLM_API_KEY: /)] });
  });

  it('serviço desconhecido ou ausente', () => {
    expect(checkEnv('backoffice-web', generator)).toEqual({ kind: 'unknown-service' });
    expect(checkEnv(undefined, generator)).toEqual({ kind: 'unknown-service' });
  });
});

describe('check-env.ts como entrypoint', () => {
  const script = fileURLToPath(new URL('./check-env.ts', import.meta.url));
  const run = (args: string[], env: Record<string, string | undefined>) => {
    // Só o PATH do ambiente do Vitest: o resto vem da fixture.
    const childEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, ...env };
    const result = spawnSync(process.execPath, [script, ...args], {
      env: childEnv,
      encoding: 'utf8',
    });
    return { status: result.status, output: result.stdout + result.stderr };
  };

  it('sai com 0 no ambiente completo', () => {
    expect(run(['generator'], generator).status).toBe(EXIT_OK);
  });

  it('sai com 1 e nomeia a variável, sem imprimir valor nenhum', () => {
    const secret = 'token-curto-xyz';
    const { status, output } = run(['generator'], {
      ...generator,
      GENERATOR_SERVICE_TOKEN: secret,
    });
    expect(status).toBe(EXIT_INVALID);
    expect(output).toMatch(/GENERATOR_SERVICE_TOKEN/);
    expect(output).not.toContain(secret);
    expect(output).not.toContain(generator.LLM_API_KEY);
  });

  it('sem DATABASE_URL, generator-migrate sai com 1 e nomeia só a variável', () => {
    const { status, output } = run(['generator-migrate'], { DATABASE_URL: 'senha-do-banco' });
    expect(status).toBe(EXIT_INVALID);
    expect(output).toMatch(/DATABASE_URL/);
    expect(output).not.toContain('senha-do-banco');
  });

  it('sai com 2 com serviço desconhecido ou sem serviço', () => {
    for (const args of [['backoffice-web'], []]) {
      const { status, output } = run(args, generator);
      expect(status).toBe(EXIT_USAGE);
      expect(output).toMatch(/Serviço desconhecido/);
    }
  });
});
