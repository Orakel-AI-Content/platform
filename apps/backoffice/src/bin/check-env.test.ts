import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BuildRunnerEnvSchema,
  EnvSchema,
  SentryAlertEnvSchema,
  ZoneCheckEnvSchema,
} from '../env.ts';
import { checkEnv, EXIT_INVALID, EXIT_OK, EXIT_USAGE, SERVICE_SCHEMAS } from './check-env.ts';

// Ambiente de produção (DEPLOY_TARGET=cloudflare, release pelo GitHub, infra pelo tofu).
const app = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://orakel:x@postgres:5432/orakel',
  ACCESS_TEAM_DOMAIN: 'orakel.cloudflareaccess.com',
  ACCESS_JWKS_URL: 'https://orakel.cloudflareaccess.com/cdn-cgi/access/certs',
  ACCESS_AUD: 'aud',
  EXPORT_BUILD_TOKEN: 'b'.repeat(32),
  EXPORT_PREVIEW_TOKEN: 'p'.repeat(32),
  GENERATOR_TOKEN: 'g'.repeat(32),
  S3_ENDPOINT: 'https://conta.r2.cloudflarestorage.com',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  PREVIEW_BASE_URL: 'https://preview.orakel.example',
  LLM_API_KEY: 'sk-ant-teste',
};
const accountId = 'a'.repeat(32);
const worker = {
  ...app,
  DEPLOY_TARGET: 'cloudflare',
  CLOUDFLARE_ZONE_READ_TOKEN: 'z'.repeat(32),
  CLOUDFLARE_ACCOUNT_ID: accountId,
};
const buildRunner = {
  ...app,
  DOCKER_HOST: 'tcp://docker-socket-proxy:2375',
  SITE_BUILDER_IMAGE: 'ghcr.io/orakel-ai-content/site-builder',
  INFRA_RUNNER_IMAGE: 'ghcr.io/orakel-ai-content/infra-runner',
  INFRA_RUNNER_TAG: 'abc123',
  DEPLOY_TARGET: 'cloudflare',
  CLOUDFLARE_API_TOKEN: 'd'.repeat(32),
  CLOUDFLARE_ACCOUNT_ID: accountId,
  GITHUB_RELEASE_TOKEN: `github_pat_${'a'.repeat(40)}`,
  INFRA_EMAIL_FORWARD_TO: 'caixa@orakel.example',
  CLOUDFLARE_INFRA_TOKEN: 'i'.repeat(32),
  TOFU_STATE_ACCESS_KEY_ID: 'tk',
  TOFU_STATE_SECRET_ACCESS_KEY: 'ts',
  TOFU_STATE_PASSPHRASE: 'p'.repeat(16),
};

describe('checkEnv: ambiente de cada serviço com os schemas do boot', () => {
  it('cada serviço da imagem aplica os schemas do próprio boot', () => {
    expect(SERVICE_SCHEMAS).toEqual({
      'backoffice-migrate': [EnvSchema],
      'backoffice-web': [EnvSchema],
      'backoffice-worker': [EnvSchema, ZoneCheckEnvSchema, SentryAlertEnvSchema],
      'build-runner': [EnvSchema, BuildRunnerEnvSchema],
    });
  });

  it.each([
    ['backoffice-migrate', app],
    ['backoffice-web', app],
    ['backoffice-worker', worker],
    ['build-runner', buildRunner],
  ])('%s com o ambiente completo passa', (service, env) => {
    expect(checkEnv(service, env)).toEqual({ kind: 'ok' });
  });

  it('o worker na Cloudflare sem o token de leitura da zona é barrado e o nomeia', () => {
    const result = checkEnv('backoffice-worker', {
      ...worker,
      CLOUDFLARE_ZONE_READ_TOKEN: undefined,
    });
    expect(result.kind).toBe('invalid');
    expect(result.kind === 'invalid' && result.lines.join('\n')).toMatch(
      /CLOUDFLARE_ZONE_READ_TOKEN/,
    );
  });

  it('vazio conta como ausente, como no compose', () => {
    expect(checkEnv('backoffice-worker', { ...worker, CLOUDFLARE_ZONE_READ_TOKEN: '' }).kind).toBe(
      'invalid',
    );
  });

  it('lista os problemas de todos os schemas do serviço', () => {
    const result = checkEnv('build-runner', {
      ...buildRunner,
      DATABASE_URL: undefined,
      DOCKER_HOST: undefined,
    });
    expect(result.kind === 'invalid' && result.lines).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^- DATABASE_URL: /),
        expect.stringMatching(/^- DOCKER_HOST: /),
      ]),
    );
  });

  // platform#1020: as regras cruzadas rodam mesmo com outro campo do schema inválido. Sem o `when`,
  // um campo ausente (issue que aborta, ao contrário de `min` ou `regex`) as fazia ser puladas.
  describe('lista numa rodada o campo inválido e o que a regra cruzada exige', () => {
    it('web: a URL do banco ausente e a chave do provedor', () => {
      expect(
        checkEnv('backoffice-web', { ...app, DATABASE_URL: undefined, LLM_API_KEY: undefined }),
      ).toEqual({
        kind: 'invalid',
        lines: [
          expect.stringMatching(/^- DATABASE_URL: /),
          expect.stringMatching(/^- LLM_API_KEY: /),
        ],
      });
    });

    it('build-runner: o DOCKER_HOST ausente e um segredo do tofu', () => {
      expect(
        checkEnv('build-runner', {
          ...buildRunner,
          DOCKER_HOST: undefined,
          TOFU_STATE_PASSPHRASE: undefined,
        }),
      ).toEqual({
        kind: 'invalid',
        lines: [
          expect.stringMatching(/^- DOCKER_HOST: /),
          expect.stringMatching(/^- TOFU_STATE_PASSPHRASE: /),
        ],
      });
    });

    it('worker: o token da zona curto e o EDGE_LOCAL_URL do deploy local', () => {
      expect(
        checkEnv('backoffice-worker', {
          ...worker,
          DEPLOY_TARGET: 'local',
          CLOUDFLARE_ZONE_READ_TOKEN: 'curto',
        }),
      ).toEqual({
        kind: 'invalid',
        lines: [
          expect.stringMatching(/^- CLOUDFLARE_ZONE_READ_TOKEN: /),
          expect.stringMatching(/^- EDGE_LOCAL_URL: /),
        ],
      });
    });
  });

  it('com a condição da regra cruzada inválida, só ela, sem o que a regra exigiria', () => {
    expect(
      checkEnv('backoffice-web', { ...app, LLM_MODEL: 'gpt', LLM_API_KEY: undefined }),
    ).toEqual({ kind: 'invalid', lines: [expect.stringMatching(/^- LLM_MODEL: /)] });
  });

  it('o web não exige o que só o worker usa', () => {
    expect(checkEnv('backoffice-web', { ...app, DEPLOY_TARGET: 'cloudflare' })).toEqual({
      kind: 'ok',
    });
  });

  it('serviço desconhecido ou ausente', () => {
    expect(checkEnv('postgres', app)).toEqual({ kind: 'unknown-service' });
    expect(checkEnv('toString', app)).toEqual({ kind: 'unknown-service' });
    expect(checkEnv(undefined, app)).toEqual({ kind: 'unknown-service' });
  });
});

describe('check-env.ts como entrypoint', () => {
  const script = fileURLToPath(new URL('./check-env.ts', import.meta.url));
  const run = (args: string[], env: Record<string, string | undefined>) => {
    // Só o PATH do ambiente do Vitest: o resto vem da fixture.
    const childEnv: Record<string, string | undefined> = { PATH: process.env.PATH, ...env };
    const result = spawnSync(process.execPath, [script, ...args], {
      env: childEnv as NodeJS.ProcessEnv,
      encoding: 'utf8',
    });
    return { status: result.status, output: result.stdout + result.stderr };
  };

  it('sai com 0 no ambiente completo', () => {
    expect(run(['backoffice-worker'], worker).status).toBe(EXIT_OK);
  });

  it('sai com 1 e nomeia a variável, sem imprimir valor nenhum', () => {
    const secret = 'segredo-curto-xyz';
    const env = { ...worker, CLOUDFLARE_ZONE_READ_TOKEN: secret, GENERATOR_TOKEN: 'outro-segredo' };
    const { status, output } = run(['backoffice-worker'], env);
    expect(status).toBe(EXIT_INVALID);
    expect(output).toMatch(/CLOUDFLARE_ZONE_READ_TOKEN/);
    expect(output).toMatch(/GENERATOR_TOKEN/);
    expect(output).not.toContain(secret);
    expect(output).not.toContain('outro-segredo');
    // Nem os válidos (os curtos, como 'k', aparecem em qualquer texto).
    for (const value of Object.values(env).filter((v) => v.length >= 16)) {
      expect(output).not.toContain(value);
    }
  });

  it('sai com 2 com serviço desconhecido ou sem serviço', () => {
    for (const args of [['postgres'], []]) {
      const { status, output } = run(args, app);
      expect(status).toBe(EXIT_USAGE);
      expect(output).toMatch(/Serviço desconhecido/);
    }
  });
});
