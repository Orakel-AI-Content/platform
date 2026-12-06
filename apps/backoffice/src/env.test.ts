import { describe, expect, it } from 'vitest';

import {
  findAudienceEnv,
  parseAudienceEnv,
  parseBuildRunnerEnv,
  parseDatabaseEnv,
  parseEnv,
  parseSentryAlertEnv,
  parseZoneCheckEnv,
} from './env.ts';

const valid = {
  DATABASE_URL: 'postgres://orakel:x@localhost:5432/orakel',
  ACCESS_TEAM_DOMAIN: 'orakel.cloudflareaccess.com',
  ACCESS_JWKS_URL: 'https://orakel.cloudflareaccess.com/cdn-cgi/access/certs',
  ACCESS_AUD: 'aud',
  EXPORT_BUILD_TOKEN: 'b'.repeat(32),
  EXPORT_PREVIEW_TOKEN: 'p'.repeat(32),
  GENERATOR_TOKEN: 'g'.repeat(32),
  S3_ENDPOINT: 'http://localhost:8333',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  PREVIEW_BASE_URL: 'https://preview.orakel.localhost',
  LLM_API_KEY: 'sk-ant-teste',
};

describe('parseEnv', () => {
  it('aceita o ambiente completo, com padrões', () => {
    expect(parseEnv(valid)).toMatchObject({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      BUILD_WINDOW_SECONDS: 60,
      PUBLISH_DAILY_LIMIT: 10,
    });
  });

  it('falha no boot listando tudo o que falta ou é inválido', () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: undefined, GENERATOR_TOKEN: 'curto' })).toThrow(
      /DATABASE_URL[\s\S]*GENERATOR_TOKEN/,
    );
  });

  it('exige a URL da visualização da revisão', () => {
    expect(() => parseEnv({ ...valid, PREVIEW_BASE_URL: undefined })).toThrow(/PREVIEW_BASE_URL/);
    expect(() => parseEnv({ ...valid, PREVIEW_BASE_URL: 'preview' })).toThrow(/PREVIEW_BASE_URL/);
  });

  it('a página de erro do E2E fica desligada sem E2E_ERROR_ROUTE', () => {
    expect(parseEnv(valid).E2E_ERROR_ROUTE).toBe(false);
    expect(parseEnv({ ...valid, E2E_ERROR_ROUTE: '1' }).E2E_ERROR_ROUTE).toBe(true);
  });

  it('SENTRY_DSN e HEARTBEAT_BASE_URL vazios desligam as integrações', () => {
    expect(parseEnv({ ...valid, SENTRY_DSN: '', HEARTBEAT_BASE_URL: '' })).toMatchObject({
      SENTRY_DSN: '',
    });
  });
});

describe('parseEnv: geração (LLM_*)', () => {
  it('padrão anthropic:claude-haiku-5-5, sem tabela de preços', () => {
    expect(parseEnv(valid)).toMatchObject({
      LLM_MODEL: 'anthropic:claude-haiku-5-5',
      LLM_API_KEY: 'sk-ant-teste',
      LLM_PRICING: {},
    });
    expect(parseEnv({ ...valid, LLM_MODEL: '', LLM_PRICING: '' })).toMatchObject({
      LLM_MODEL: 'anthropic:claude-haiku-5-5',
      LLM_PRICING: {},
    });
  });

  it('a chave do provedor é obrigatória fora do modo fixture', () => {
    expect(() => parseEnv({ ...valid, LLM_API_KEY: undefined })).toThrow(/LLM_API_KEY/);
    expect(() => parseEnv({ ...valid, LLM_API_KEY: '' })).toThrow(/LLM_API_KEY/);
    expect(parseEnv({ ...valid, LLM_API_KEY: '', LLM_MODEL: 'fixture' })).toMatchObject({
      LLM_MODEL: 'fixture',
    });
  });

  it('só aceita fixture ou anthropic:<modelo>', () => {
    expect(parseEnv({ ...valid, LLM_MODEL: 'anthropic:claude-sonnet-5-5' }).LLM_MODEL).toBe(
      'anthropic:claude-sonnet-5-5',
    );
    expect(() => parseEnv({ ...valid, LLM_MODEL: 'openai:gpt' })).toThrow(/LLM_MODEL/);
    expect(() => parseEnv({ ...valid, LLM_MODEL: 'claude-haiku-5-5' })).toThrow(/LLM_MODEL/);
  });

  it('a rota interna do gerador é o backoffice-web da rede internal, por padrão', () => {
    expect(parseEnv(valid).GENERATOR_API_URL).toBe('http://backoffice-web:3000');
    expect(parseEnv({ ...valid, GENERATOR_API_URL: '' }).GENERATOR_API_URL).toBe(
      'http://backoffice-web:3000',
    );
    expect(
      parseEnv({ ...valid, GENERATOR_API_URL: 'http://localhost:3000' }).GENERATOR_API_URL,
    ).toBe('http://localhost:3000');
    expect(() => parseEnv({ ...valid, GENERATOR_API_URL: 'nao-e-url' })).toThrow(
      /GENERATOR_API_URL/,
    );
  });

  it('o endereço e a credencial do motor são opcionais e validados quando presentes', () => {
    for (const env of [
      parseEnv(valid),
      parseEnv({ ...valid, GENERATOR_SERVICE_URL: '', GENERATOR_SERVICE_TOKEN: '' }),
    ]) {
      expect(env.GENERATOR_SERVICE_URL).toBeUndefined();
      expect(env.GENERATOR_SERVICE_TOKEN).toBeUndefined();
    }
    expect(
      parseEnv({
        ...valid,
        GENERATOR_SERVICE_URL: 'http://generator:8080',
        GENERATOR_SERVICE_TOKEN: 's'.repeat(32),
      }),
    ).toMatchObject({ GENERATOR_SERVICE_URL: 'http://generator:8080' });
    expect(() => parseEnv({ ...valid, GENERATOR_SERVICE_URL: 'nao-e-url' })).toThrow(
      /GENERATOR_SERVICE_URL/,
    );
    expect(() => parseEnv({ ...valid, GENERATOR_SERVICE_TOKEN: 'curto' })).toThrow(
      /GENERATOR_SERVICE_TOKEN/,
    );
  });

  it('a rodada diária roda às 9h UTC por padrão, e aceita só expressão de 5 campos', () => {
    expect(parseEnv(valid).GENERATION_ROUND_CRON).toBe('0 9 * * *');
    expect(parseEnv({ ...valid, GENERATION_ROUND_CRON: '' }).GENERATION_ROUND_CRON).toBe(
      '0 9 * * *',
    );
    expect(parseEnv({ ...valid, GENERATION_ROUND_CRON: '30 10 * * *' }).GENERATION_ROUND_CRON).toBe(
      '30 10 * * *',
    );
    expect(() => parseEnv({ ...valid, GENERATION_ROUND_CRON: '0 9 * *' })).toThrow(
      /GENERATION_ROUND_CRON/,
    );
    expect(() => parseEnv({ ...valid, GENERATION_ROUND_CRON: '0 9 * * * tarefa' })).toThrow(
      /GENERATION_ROUND_CRON/,
    );
  });

  it('o pipeline de artigo é article por padrão, e vazio conta como ausente', () => {
    expect(parseEnv(valid).GENERATOR_ARTICLE_PIPELINE).toBe('article');
    expect(parseEnv({ ...valid, GENERATOR_ARTICLE_PIPELINE: '' }).GENERATOR_ARTICLE_PIPELINE).toBe(
      'article',
    );
    expect(
      parseEnv({ ...valid, GENERATOR_ARTICLE_PIPELINE: 'artigo-v1' }).GENERATOR_ARTICLE_PIPELINE,
    ).toBe('artigo-v1');
    expect(() => parseEnv({ ...valid, GENERATOR_ARTICLE_PIPELINE: 'x'.repeat(101) })).toThrow(
      /GENERATOR_ARTICLE_PIPELINE/,
    );
  });

  it('lê a tabela de preços em JSON e recusa JSON ou preço inválido', () => {
    const pricing = '{"anthropic:claude-haiku-5-5":{"input":0.1,"output":0.5}}';
    expect(parseEnv({ ...valid, LLM_PRICING: pricing }).LLM_PRICING).toEqual({
      'anthropic:claude-haiku-5-5': { input: 0.1, output: 0.5 },
    });
    expect(() => parseEnv({ ...valid, LLM_PRICING: '{x' })).toThrow(/LLM_PRICING/);
    expect(() => parseEnv({ ...valid, LLM_PRICING: '{"m":{"input":-1,"output":0}}' })).toThrow(
      /LLM_PRICING/,
    );
  });
});

describe('parseBuildRunnerEnv', () => {
  const runner = {
    DOCKER_HOST: 'tcp://docker-socket-proxy:2375',
    SITE_BUILDER_IMAGE: 'ghcr.io/orakel-ai-content/site-builder',
    INFRA_RUNNER_IMAGE: 'ghcr.io/orakel-ai-content/infra-runner',
    EDGE_LOCAL_URL: 'http://edge-local:8081',
    RELEASE_DRIVER: 'local',
    SITE_BUILDER_TAG: 'local',
    INFRA_DRIVER: 'local',
  };
  const token = `github_pat_${'a'.repeat(40)}`;

  it('alvo local com os padrões das redes', () => {
    expect(parseBuildRunnerEnv(runner)).toMatchObject({
      DEPLOY_TARGET: 'local',
      SITE_BUILDER_TAG: 'local',
      BUILD_EXPORT_NETWORK: 'orakel-export',
      BUILD_PUBLISH_NETWORK: 'orakel-publish',
      BUILD_INTERNAL_NETWORK: 'orakel-internal',
    });
  });

  it('a tag padrão é opcional, mas o driver local a exige', () => {
    const github = { ...runner, RELEASE_DRIVER: 'github', GITHUB_RELEASE_TOKEN: token };
    expect(
      parseBuildRunnerEnv({ ...github, SITE_BUILDER_TAG: undefined }).SITE_BUILDER_TAG,
    ).toBeUndefined();
    expect(
      parseBuildRunnerEnv({ ...github, SITE_BUILDER_TAG: '' }).SITE_BUILDER_TAG,
    ).toBeUndefined();
    expect(() => parseBuildRunnerEnv({ ...runner, SITE_BUILDER_TAG: undefined })).toThrow(
      /SITE_BUILDER_TAG/,
    );
    expect(() => parseBuildRunnerEnv({ ...runner, SITE_BUILDER_TAG: '' })).toThrow(
      /SITE_BUILDER_TAG/,
    );
  });

  it('cada alvo exige o próprio destino', () => {
    expect(() => parseBuildRunnerEnv({ ...runner, EDGE_LOCAL_URL: undefined })).toThrow(
      /EDGE_LOCAL_URL/,
    );
    expect(() => parseBuildRunnerEnv({ ...runner, DEPLOY_TARGET: 'cloudflare' })).toThrow(
      /CLOUDFLARE_API_TOKEN/,
    );
  });

  it('variável vazia (repassada pelo compose) conta como ausente', () => {
    expect(() =>
      parseBuildRunnerEnv({
        ...runner,
        DEPLOY_TARGET: 'cloudflare',
        CLOUDFLARE_API_TOKEN: '',
        CLOUDFLARE_ACCOUNT_ID: '',
      }),
    ).toThrow(/CLOUDFLARE_API_TOKEN/);
    expect(parseBuildRunnerEnv({ ...runner, CLOUDFLARE_API_TOKEN: '' })).toMatchObject({
      DEPLOY_TARGET: 'local',
    });
  });

  it('o driver da release é github por padrão e exige o PAT (ADR 0023)', () => {
    const github = { ...runner, RELEASE_DRIVER: undefined };
    expect(() => parseBuildRunnerEnv(github)).toThrow(/GITHUB_RELEASE_TOKEN/);
    expect(() => parseBuildRunnerEnv({ ...github, GITHUB_RELEASE_TOKEN: '' })).toThrow(
      /GITHUB_RELEASE_TOKEN/,
    );
    expect(() => parseBuildRunnerEnv({ ...runner, RELEASE_DRIVER: 'github' })).toThrow(
      /GITHUB_RELEASE_TOKEN/,
    );
    expect(parseBuildRunnerEnv({ ...github, GITHUB_RELEASE_TOKEN: token })).toMatchObject({
      RELEASE_DRIVER: 'github',
    });
    expect(() => parseBuildRunnerEnv({ ...runner, RELEASE_DRIVER: 'ghcr' })).toThrow(
      /RELEASE_DRIVER/,
    );
  });

  it('o driver local dispensa o PAT', () => {
    expect(parseBuildRunnerEnv(runner)).toMatchObject({ RELEASE_DRIVER: 'local' });
    expect(parseBuildRunnerEnv(runner).GITHUB_RELEASE_TOKEN).toBeUndefined();
  });

  it('o PAT do GitHub é fine-grained; o repositório tem padrão', () => {
    expect(parseBuildRunnerEnv(runner)).toMatchObject({
      GITHUB_RELEASE_REPOSITORY: 'Orakel-AI-Content/platform',
    });
    expect(
      parseBuildRunnerEnv({ ...runner, GITHUB_RELEASE_TOKEN: '' }).GITHUB_RELEASE_TOKEN,
    ).toBeUndefined();
    expect(
      parseBuildRunnerEnv({ ...runner, GITHUB_RELEASE_TOKEN: token }).GITHUB_RELEASE_TOKEN,
    ).toBe(token);
  });

  it('recusa PAT clássico sem repetir o valor', () => {
    const run = () => parseBuildRunnerEnv({ ...runner, GITHUB_RELEASE_TOKEN: 'ghp_segredo123' });
    expect(run).toThrow(/GITHUB_RELEASE_TOKEN/);
    expect(run).not.toThrow(/segredo/);
  });

  it('exige a imagem do infra-runner', () => {
    expect(() => parseBuildRunnerEnv({ ...runner, INFRA_RUNNER_IMAGE: undefined })).toThrow(
      /INFRA_RUNNER_IMAGE/,
    );
  });

  describe('driver da infra (ADR 0027)', () => {
    const secrets = {
      CLOUDFLARE_INFRA_TOKEN: 'segredo-infra-'.padEnd(40, 'x'),
      TOFU_STATE_ACCESS_KEY_ID: 'segredo-chave',
      TOFU_STATE_SECRET_ACCESS_KEY: 'segredo-acesso',
      TOFU_STATE_PASSPHRASE: 'segredo-senha-do-estado',
    };
    const inputs = {
      INFRA_RUNNER_TAG: 'abc1234',
      INFRA_EMAIL_FORWARD_TO: 'caixa@orakel.example',
      CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32),
    };
    const tofu = { ...runner, ...secrets, ...inputs, INFRA_DRIVER: 'tofu' };

    it('tofu com todos os segredos e entradas sobe', () => {
      expect(parseBuildRunnerEnv(tofu)).toMatchObject({
        INFRA_DRIVER: 'tofu',
        ...secrets,
        ...inputs,
      });
    });

    it.each(Object.keys(inputs))('tofu sem %s não sobe e diz qual falta', (name) => {
      for (const value of [undefined, '']) {
        expect(() => parseBuildRunnerEnv({ ...tofu, [name]: value })).toThrow(
          new RegExp(`- ${name}: Defina ${name}`),
        );
      }
    });

    it('recusa caixa central que não é e-mail', () => {
      expect(() =>
        parseBuildRunnerEnv({ ...tofu, INFRA_EMAIL_FORWARD_TO: 'caixa-central' }),
      ).toThrow(/INFRA_EMAIL_FORWARD_TO/);
    });

    it('a falha forçada é só do driver local e só numa etapa conhecida', () => {
      expect(parseBuildRunnerEnv({ ...runner, INFRA_LOCAL_FAIL_STEP: 'dns' })).toMatchObject({
        INFRA_LOCAL_FAIL_STEP: 'dns',
      });
      expect(
        parseBuildRunnerEnv({ ...runner, INFRA_LOCAL_FAIL_STEP: '' }).INFRA_LOCAL_FAIL_STEP,
      ).toBeUndefined();
      expect(() => parseBuildRunnerEnv({ ...runner, INFRA_LOCAL_FAIL_STEP: 'zona' })).toThrow(
        /INFRA_LOCAL_FAIL_STEP/,
      );
      expect(() => parseBuildRunnerEnv({ ...tofu, INFRA_LOCAL_FAIL_STEP: 'dns' })).toThrow(
        /INFRA_LOCAL_FAIL_STEP só vale com INFRA_DRIVER=local/,
      );
    });

    it('os sites desatualizados simulados são uma lista, só do driver local', () => {
      expect(
        parseBuildRunnerEnv({ ...runner, INFRA_LOCAL_DRIFT_SITES: 'exemplo-a, exemplo-b,' })
          .INFRA_LOCAL_DRIFT_SITES,
      ).toEqual(['exemplo-a', 'exemplo-b']);
      expect(
        parseBuildRunnerEnv({ ...runner, INFRA_LOCAL_DRIFT_SITES: 'e2e-drift-*' })
          .INFRA_LOCAL_DRIFT_SITES,
      ).toEqual(['e2e-drift-*']);
      expect(
        parseBuildRunnerEnv({ ...runner, INFRA_LOCAL_DRIFT_SITES: '' }).INFRA_LOCAL_DRIFT_SITES,
      ).toBeUndefined();
      expect(() => parseBuildRunnerEnv({ ...tofu, INFRA_LOCAL_DRIFT_SITES: 'exemplo-a' })).toThrow(
        /INFRA_LOCAL_DRIFT_SITES só vale com INFRA_DRIVER=local/,
      );
    });

    it.each(Object.keys(secrets))(
      'tofu sem %s não sobe, diz qual falta e não repete os outros segredos',
      (name) => {
        for (const value of [undefined, '']) {
          const run = () => parseBuildRunnerEnv({ ...tofu, [name]: value });
          expect(run).toThrow(new RegExp(`- ${name}: Defina ${name}`));
          expect(run).not.toThrow(/segredo/);
        }
      },
    );

    it('é tofu por padrão, também com a variável vazia', () => {
      for (const value of [undefined, '']) {
        expect(() => parseBuildRunnerEnv({ ...runner, INFRA_DRIVER: value })).toThrow(
          /TOFU_STATE_PASSPHRASE/,
        );
        expect(parseBuildRunnerEnv({ ...tofu, INFRA_DRIVER: value }).INFRA_DRIVER).toBe('tofu');
      }
    });

    it('local sobe sem os segredos', () => {
      const env = parseBuildRunnerEnv(runner);
      expect(env.INFRA_DRIVER).toBe('local');
      expect(env.INFRA_RUNNER_TAG).toBeUndefined();
      expect(env.INFRA_EMAIL_FORWARD_TO).toBeUndefined();
      expect(env.CLOUDFLARE_INFRA_TOKEN).toBeUndefined();
      expect(env.TOFU_STATE_PASSPHRASE).toBeUndefined();
    });

    it('recusa driver desconhecido e senha curta sem repetir o valor', () => {
      expect(() => parseBuildRunnerEnv({ ...runner, INFRA_DRIVER: 'terraform' })).toThrow(
        /INFRA_DRIVER/,
      );
      const run = () => parseBuildRunnerEnv({ ...tofu, TOFU_STATE_PASSPHRASE: 'segredo' });
      expect(run).toThrow(/TOFU_STATE_PASSPHRASE/);
      expect(run).not.toThrow(/segredo/);
    });

    it('o ambiente do web, do worker e da zona não conhece os segredos', () => {
      const app = parseEnv({ ...valid, ...secrets });
      const zone = parseZoneCheckEnv({ EDGE_LOCAL_URL: 'http://edge-local:8081', ...secrets });
      for (const name of Object.keys(secrets)) {
        expect(app).not.toHaveProperty(name);
        expect(zone).not.toHaveProperty(name);
      }
    });
  });

  it('o Docker é sempre por TCP (o proxy), nunca pelo socket', () => {
    expect(() =>
      parseBuildRunnerEnv({ ...runner, DOCKER_HOST: 'unix:///var/run/docker.sock' }),
    ).toThrow(/DOCKER_HOST/);
  });
});

describe('parseDatabaseEnv (#145)', () => {
  it('exige só a DATABASE_URL: o resto do ambiente do app pode faltar', () => {
    expect(parseDatabaseEnv({ DATABASE_URL: valid.DATABASE_URL })).toBe(valid.DATABASE_URL);
    // Sem PREVIEW_BASE_URL (e o resto), o ambiente completo recusa; o do banco, não.
    expect(() => parseEnv({ DATABASE_URL: valid.DATABASE_URL })).toThrow(/PREVIEW_BASE_URL/);
  });

  it('sem DATABASE_URL, ou com uma URL inválida, recusa com o nome da variável', () => {
    expect(() => parseDatabaseEnv({})).toThrow(/DATABASE_URL/);
    expect(() => parseDatabaseEnv({ DATABASE_URL: 'banco' })).toThrow(/DATABASE_URL/);
  });
});

describe('parseAudienceEnv (#545)', () => {
  const audience = {
    AE_SQL_TRANSPORT: 'clickhouse',
    AE_SQL_URL: 'http://orakel:orakel-local@localhost:8123',
  };

  it('aceita o transporte clickhouse com a URL', () => {
    expect(parseAudienceEnv(audience)).toEqual(audience);
  });

  it('recusa transporte diferente de clickhouse e URL inválida, sem repetir a URL', () => {
    expect(() => parseAudienceEnv({ ...audience, AE_SQL_TRANSPORT: 'cloudflare' })).toThrow(
      /AE_SQL_TRANSPORT/,
    );
    expect(() => parseAudienceEnv({ ...audience, AE_SQL_TRANSPORT: undefined })).toThrow(
      /AE_SQL_TRANSPORT/,
    );
    expect(() => parseAudienceEnv({ ...audience, AE_SQL_URL: 'orakel-local@clickhouse' })).toThrow(
      /^(?![\s\S]*orakel-local)[\s\S]*AE_SQL_URL/,
    );
  });

  it('o ambiente do app não exige AE_SQL_*', () => {
    expect(() => parseEnv(valid)).not.toThrow();
  });

  it('findAudienceEnv: sem nenhuma AE_SQL_* é undefined; só uma delas lança (#547)', () => {
    expect(findAudienceEnv({})).toBeUndefined();
    expect(findAudienceEnv({ AE_SQL_TRANSPORT: '', AE_SQL_URL: '' })).toBeUndefined();
    expect(findAudienceEnv(audience)).toEqual(audience);
    expect(() => findAudienceEnv({ AE_SQL_URL: audience.AE_SQL_URL })).toThrow(/AE_SQL_TRANSPORT/);
  });
});

describe('parseZoneCheckEnv (workspace#85)', () => {
  const zoneToken = 'z'.repeat(40);
  const accountId = 'a'.repeat(32);

  it('local exige EDGE_LOCAL_URL', () => {
    expect(parseZoneCheckEnv({ EDGE_LOCAL_URL: 'http://edge-local:8081' })).toEqual({
      DEPLOY_TARGET: 'local',
      EDGE_LOCAL_URL: 'http://edge-local:8081',
    });
    expect(() => parseZoneCheckEnv({ DEPLOY_TARGET: 'local', EDGE_LOCAL_URL: '' })).toThrow(
      /EDGE_LOCAL_URL/,
    );
  });

  it('cloudflare exige o token só de leitura e a conta; o de deploy não serve', () => {
    expect(
      parseZoneCheckEnv({
        DEPLOY_TARGET: 'cloudflare',
        CLOUDFLARE_ZONE_READ_TOKEN: zoneToken,
        CLOUDFLARE_ACCOUNT_ID: accountId,
      }),
    ).toMatchObject({ CLOUDFLARE_ZONE_READ_TOKEN: zoneToken, CLOUDFLARE_ACCOUNT_ID: accountId });
    expect(() =>
      parseZoneCheckEnv({
        DEPLOY_TARGET: 'cloudflare',
        CLOUDFLARE_API_TOKEN: zoneToken,
        CLOUDFLARE_ACCOUNT_ID: accountId,
      }),
    ).toThrow(/CLOUDFLARE_ZONE_READ_TOKEN/);
    expect(() =>
      parseZoneCheckEnv({ DEPLOY_TARGET: 'cloudflare', CLOUDFLARE_ZONE_READ_TOKEN: zoneToken }),
    ).toThrow(/CLOUDFLARE_ACCOUNT_ID/);
  });

  it('a mensagem de erro não repete o token', () => {
    const short = 'segredo-curto';
    expect(() =>
      parseZoneCheckEnv({
        DEPLOY_TARGET: 'cloudflare',
        CLOUDFLARE_ZONE_READ_TOKEN: short,
        CLOUDFLARE_ACCOUNT_ID: accountId,
      }),
    ).toThrow(/^(?![\s\S]*segredo-curto)[\s\S]*CLOUDFLARE_ZONE_READ_TOKEN/);
  });

  it('o ambiente do app não exige nenhuma variável da zona', () => {
    expect(() => parseEnv(valid)).not.toThrow();
  });
});

describe('parseSentryAlertEnv (platform#993)', () => {
  const full = {
    SENTRY_API_TOKEN: 's'.repeat(64),
    SENTRY_ORG: 'orakel',
    SENTRY_PROJECT: 'backoffice',
    SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T0/B0/x',
  };

  it('com as quatro variáveis liga o aviso, no host padrão ou no da região', () => {
    expect(parseSentryAlertEnv(full)).toEqual({
      apiUrl: 'https://sentry.io',
      token: full.SENTRY_API_TOKEN,
      org: 'orakel',
      projects: ['backoffice'],
      webhookUrl: full.SLACK_WEBHOOK_URL,
    });
    expect(parseSentryAlertEnv({ ...full, SENTRY_API_URL: 'https://de.sentry.io' })).toMatchObject({
      apiUrl: 'https://de.sentry.io',
    });
  });

  it.each(Object.keys(full))('com %s vazia, o aviso fica desligado', (name) => {
    expect(parseSentryAlertEnv({ ...full, [name]: '' })).toBeUndefined();
  });

  it('sem nenhuma variável, desligado e sem erro (o worker sobe)', () => {
    expect(parseSentryAlertEnv({})).toBeUndefined();
  });

  it('valor inválido falha sem repetir o valor', () => {
    const webhook = 'http://hooks.slack.com/services/segredo';
    expect(() => parseSentryAlertEnv({ ...full, SLACK_WEBHOOK_URL: webhook })).toThrow(
      /SLACK_WEBHOOK_URL/,
    );
    try {
      parseSentryAlertEnv({ ...full, SLACK_WEBHOOK_URL: webhook });
    } catch (error) {
      expect(String(error)).not.toContain('segredo');
    }
  });

  it('SENTRY_PROJECT aceita uma lista, na ordem dada (platform#1089)', () => {
    expect(parseSentryAlertEnv({ ...full, SENTRY_PROJECT: 'backoffice, generator' })).toMatchObject(
      { projects: ['backoffice', 'generator'] },
    );
  });

  it.each(['backoffice,backoffice', 'backoffice,', 'backoffice,gera dor'])(
    'SENTRY_PROJECT=%s é inválida, sem repetir o token',
    (projects) => {
      expect(() => parseSentryAlertEnv({ ...full, SENTRY_PROJECT: projects })).toThrow(
        /SENTRY_PROJECT/,
      );
      try {
        parseSentryAlertEnv({ ...full, SENTRY_PROJECT: projects });
      } catch (error) {
        expect(String(error)).not.toContain(full.SENTRY_API_TOKEN);
      }
    },
  );

  it('o ambiente do app não exige nenhuma variável do aviso', () => {
    expect(() => parseEnv(valid)).not.toThrow();
  });
});
