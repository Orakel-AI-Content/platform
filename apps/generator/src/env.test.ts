import { IMAGE_PLAN_BODY_IMAGES_LIMIT } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { EnvError, parseEnv } from './env.ts';

const TOKEN = 'token-do-backoffice-para-o-motor-0001';
const DATABASE_URL = 'postgres://orakel:senha-do-banco@postgres:5432/orakel';
const BACKOFFICE_URL = 'http://backoffice-web:3000';
const GENERATOR_TOKEN = 'token-do-motor-para-o-backoffice-0001';
const STORAGE = {
  S3_ENDPOINT: 'http://s3:8333',
  S3_ACCESS_KEY_ID: 'chave-de-acesso-do-motor',
  S3_SECRET_ACCESS_KEY: 'segredo-do-armazenamento-do-motor',
};
const GOOGLE_IMAGE = 'google:gemini-imagem-de-teste-1.0';
const IMAGE_KEY = 'chave-do-provedor-de-imagem';
const OPENROUTER_IMAGE = 'openrouter:google/gemini-imagem-de-teste-1.0';
const OPENROUTER_KEY = 'sk-or-chave-do-openrouter-de-teste';
const FIXTURE = {
  GENERATOR_SERVICE_TOKEN: TOKEN,
  BACKOFFICE_URL,
  GENERATOR_TOKEN,
  DATABASE_URL,
  ...STORAGE,
  LLM_MODEL: 'fixture',
};

describe('parseEnv', () => {
  it('aplica os padrões de porta e versão', () => {
    expect(parseEnv(FIXTURE)).toEqual({
      GENERATOR_PORT: 3100,
      GENERATOR_VERSION: 'local',
      GENERATOR_SERVICE_TOKEN: TOKEN,
      BACKOFFICE_URL,
      GENERATOR_TOKEN,
      DATABASE_URL,
      ...STORAGE,
      LLM_MODEL: 'fixture',
      LLM_RECIPE_MODELS: {},
      IMAGE_MODEL: 'fixture',
      PRODUCTION_STALL_MINUTES: 60,
      PRODUCTION_STAGE_MAX_ATTEMPTS: 3,
      PRODUCTION_COST_CEILING_USD: 1,
      GENERATOR_MAX_RUNNING_PRODUCTIONS: 2,
      ARTICLE_BODY_IMAGES_MAX: 2,
    });
  });

  describe('armazenamento de mídia', () => {
    it.each(['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'])(
      '%s ausente ou vazia barra o boot citando o nome, sem o valor das outras',
      (name) => {
        for (const value of [undefined, '']) {
          const parse = () => parseEnv({ ...FIXTURE, [name]: value });
          expect(parse).toThrow(EnvError);
          expect(parse).toThrow(new RegExp(name));
          expect(parse).not.toThrow(STORAGE.S3_ACCESS_KEY_ID);
          expect(parse).not.toThrow(STORAGE.S3_SECRET_ACCESS_KEY);
        }
      },
    );

    it('recusa o endpoint que não é URL citando o nome, sem o valor', () => {
      const parse = () => parseEnv({ ...FIXTURE, S3_ENDPOINT: 'armazenamento-sem-esquema' });
      expect(parse).toThrow(/S3_ENDPOINT/);
      expect(parse).not.toThrow('armazenamento-sem-esquema');
    });
  });

  describe('HEARTBEAT_BASE_URL', () => {
    it.each([
      ['ausente', undefined],
      ['vazia', ''],
    ])('%s, desliga o sinal', (_, value) => {
      expect(
        parseEnv({ ...FIXTURE, HEARTBEAT_BASE_URL: value }).HEARTBEAT_BASE_URL,
      ).toBeUndefined();
    });

    it('aceita o endereço do projeto', () => {
      expect(
        parseEnv({ ...FIXTURE, HEARTBEAT_BASE_URL: 'https://hc-ping.com/chave-de-ping' })
          .HEARTBEAT_BASE_URL,
      ).toBe('https://hc-ping.com/chave-de-ping');
    });

    it('recusa o que não é URL citando o nome, sem o valor', () => {
      const value = 'chave-de-ping-sem-esquema';
      const parse = () => parseEnv({ ...FIXTURE, HEARTBEAT_BASE_URL: value });
      expect(parse).toThrow(EnvError);
      expect(parse).toThrow(/HEARTBEAT_BASE_URL/);
      expect(parse).not.toThrow(value);
    });
  });

  describe('PRODUCTION_STALL_MINUTES', () => {
    it.each([
      ['ausente', undefined],
      ['vazio', ''],
    ])('%s, usa 60 minutos', (_, value) => {
      expect(
        parseEnv({ ...FIXTURE, PRODUCTION_STALL_MINUTES: value }).PRODUCTION_STALL_MINUTES,
      ).toBe(60);
    });

    it('converte o prazo recebido como texto', () => {
      expect(
        parseEnv({ ...FIXTURE, PRODUCTION_STALL_MINUTES: '90' }).PRODUCTION_STALL_MINUTES,
      ).toBe(90);
    });

    it.each(['0', '-5', '1.5', 'uma-hora'])('recusa %s citando o nome', (value) => {
      expect(() => parseEnv({ ...FIXTURE, PRODUCTION_STALL_MINUTES: value })).toThrow(
        /PRODUCTION_STALL_MINUTES/,
      );
    });
  });

  describe('PRODUCTION_STAGE_MAX_ATTEMPTS', () => {
    it.each([
      ['ausente', undefined],
      ['vazia', ''],
    ])('%s, usa o padrão de 3', (_, value) => {
      const env = parseEnv({ ...FIXTURE, PRODUCTION_STAGE_MAX_ATTEMPTS: value });
      expect(env.PRODUCTION_STAGE_MAX_ATTEMPTS).toBe(3);
    });

    it('converte o valor recebido como texto', () => {
      const env = parseEnv({ ...FIXTURE, PRODUCTION_STAGE_MAX_ATTEMPTS: '5' });
      expect(env.PRODUCTION_STAGE_MAX_ATTEMPTS).toBe(5);
    });

    it.each(['0', '-1', '2.5', 'tres', '26'])('%s, barra citando o nome', (value) => {
      expect(() => parseEnv({ ...FIXTURE, PRODUCTION_STAGE_MAX_ATTEMPTS: value })).toThrow(
        /PRODUCTION_STAGE_MAX_ATTEMPTS/,
      );
    });
  });

  it('converte a porta recebida como texto', () => {
    const env = parseEnv({ ...FIXTURE, GENERATOR_PORT: '4000' });
    expect(env.GENERATOR_PORT).toBe(4000);
  });

  describe('GENERATOR_MAX_RUNNING_PRODUCTIONS', () => {
    it.each([
      ['ausente', undefined],
      ['vazia', ''],
    ])('%s, usa o padrão provisório 2', (_, value) => {
      const env = parseEnv({ ...FIXTURE, GENERATOR_MAX_RUNNING_PRODUCTIONS: value });
      expect(env.GENERATOR_MAX_RUNNING_PRODUCTIONS).toBe(2);
    });

    it('converte o limite recebido como texto', () => {
      const env = parseEnv({ ...FIXTURE, GENERATOR_MAX_RUNNING_PRODUCTIONS: '5' });
      expect(env.GENERATOR_MAX_RUNNING_PRODUCTIONS).toBe(5);
    });

    it.each(['0', '-1', '1.5', 'dois'])('%s, barra citando o nome', (value) => {
      expect(() => parseEnv({ ...FIXTURE, GENERATOR_MAX_RUNNING_PRODUCTIONS: value })).toThrow(
        /GENERATOR_MAX_RUNNING_PRODUCTIONS/,
      );
    });
  });

  describe('ARTICLE_BODY_IMAGES_MAX', () => {
    it.each([
      ['ausente', undefined],
      ['vazia', ''],
    ])('%s, usa o padrão 2', (_, value) => {
      const env = parseEnv({ ...FIXTURE, ARTICLE_BODY_IMAGES_MAX: value });
      expect(env.ARTICLE_BODY_IMAGES_MAX).toBe(2);
    });

    it.each([
      ['0', 0],
      ['5', 5],
      [String(IMAGE_PLAN_BODY_IMAGES_LIMIT), IMAGE_PLAN_BODY_IMAGES_LIMIT],
    ])('converte %s, de 0 até o teto do contrato', (value, expected) => {
      expect(parseEnv({ ...FIXTURE, ARTICLE_BODY_IMAGES_MAX: value }).ARTICLE_BODY_IMAGES_MAX).toBe(
        expected,
      );
    });

    it.each(['-1', '1.5', 'duas', String(IMAGE_PLAN_BODY_IMAGES_LIMIT + 1)])(
      '%s, barra citando o nome',
      (value) => {
        expect(() => parseEnv({ ...FIXTURE, ARTICLE_BODY_IMAGES_MAX: value })).toThrow(
          /ARTICLE_BODY_IMAGES_MAX/,
        );
      },
    );
  });

  describe('SLACK_WEBHOOK_URL', () => {
    const WEBHOOK = 'https://hooks.slack.com/services/T0/B0/segredo-do-webhook';

    it.each([
      ['ausente', undefined],
      ['vazia', ''],
    ])('%s, o aviso fica desligado', (_, value) => {
      expect(parseEnv({ ...FIXTURE, SLACK_WEBHOOK_URL: value }).SLACK_WEBHOOK_URL).toBeUndefined();
    });

    it('lê o webhook', () => {
      expect(parseEnv({ ...FIXTURE, SLACK_WEBHOOK_URL: WEBHOOK }).SLACK_WEBHOOK_URL).toBe(WEBHOOK);
    });

    it.each(['http://hooks.slack.com/services/T0/B0/segredo', 'segredo-sem-url'])(
      '%s, barra citando o nome e sem repetir o valor',
      (value) => {
        let message = '';
        try {
          parseEnv({ ...FIXTURE, SLACK_WEBHOOK_URL: value });
        } catch (error) {
          message = String(error);
        }
        expect(message).toMatch(/SLACK_WEBHOOK_URL/);
        expect(message).not.toContain('segredo');
      },
    );
  });

  it('cita a variável ausente', () => {
    expect(() => parseEnv({})).toThrow(EnvError);
    expect(() => parseEnv({})).toThrow(/GENERATOR_SERVICE_TOKEN/);
  });

  describe('Backoffice', () => {
    it.each(['BACKOFFICE_URL', 'GENERATOR_TOKEN'])(
      '%s ausente ou vazia, barra citando o nome',
      (name) => {
        expect(() => parseEnv({ ...FIXTURE, [name]: undefined })).toThrow(new RegExp(name));
        expect(() => parseEnv({ ...FIXTURE, [name]: '' })).toThrow(new RegExp(name));
      },
    );

    it('token curto ou URL inválida barram sem repetir o valor', () => {
      const env = { ...FIXTURE, GENERATOR_TOKEN: 'segredo-curto', BACKOFFICE_URL: 'sem-esquema' };
      expect(() => parseEnv(env)).toThrow(
        /GENERATOR_TOKEN.*BACKOFFICE_URL|BACKOFFICE_URL.*GENERATOR_TOKEN/,
      );
      expect(() => parseEnv(env)).not.toThrow(/segredo-curto|sem-esquema/);
    });
  });

  describe('DATABASE_URL', () => {
    // O vazio é o que o compose repassa para uma variável não definida.
    it.each([
      ['ausente', undefined],
      ['vazia', ''],
    ])('%s, barra citando o nome', (_, url) => {
      expect(() => parseEnv({ ...FIXTURE, DATABASE_URL: url })).toThrow(/DATABASE_URL/);
    });

    it('inválida, barra sem repetir a URL', () => {
      const url = 'sem-esquema-senha-do-banco';
      expect(() => parseEnv({ ...FIXTURE, DATABASE_URL: url })).toThrow(/DATABASE_URL/);
      expect(() => parseEnv({ ...FIXTURE, DATABASE_URL: url })).not.toThrow(/senha-do-banco/);
    });
  });

  describe('SENTRY_DSN', () => {
    it.each([
      ['ausente', undefined],
      ['vazio', ''],
    ])('%s, desliga o rastreio sem barrar o boot', (_, dsn) => {
      expect(parseEnv({ ...FIXTURE, SENTRY_DSN: dsn }).SENTRY_DSN).toBeUndefined();
    });

    it('aceita o DSN do projeto do motor', () => {
      const dsn = 'https://chave@o1.ingest.de.sentry.io/2';
      expect(parseEnv({ ...FIXTURE, SENTRY_DSN: dsn }).SENTRY_DSN).toBe(dsn);
    });

    it('inválido, barra citando o nome e sem repetir o valor', () => {
      const dsn = 'sem-esquema-chave-do-dsn';
      expect(() => parseEnv({ ...FIXTURE, SENTRY_DSN: dsn })).toThrow(/SENTRY_DSN/);
      expect(() => parseEnv({ ...FIXTURE, SENTRY_DSN: dsn })).not.toThrow(/chave-do-dsn/);
    });
  });

  it('nunca inclui o valor recebido na mensagem', () => {
    const curto = 'segredo-curto';
    let message = '';
    try {
      parseEnv({ GENERATOR_SERVICE_TOKEN: curto, GENERATOR_PORT: 'porta-errada' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/GENERATOR_SERVICE_TOKEN/);
    expect(message).toMatch(/GENERATOR_PORT/);
    expect(message).not.toContain(curto);
    expect(message).not.toContain('porta-errada');
  });

  describe('PRODUCTION_COST_CEILING_USD', () => {
    // O vazio é o que o compose repassa para uma variável não definida.
    it.each([
      ['ausente', undefined],
      ['vazia', ''],
    ])('%s, vale US$ 1,00', (_, value) => {
      expect(parseEnv({ ...FIXTURE, PRODUCTION_COST_CEILING_USD: value })).toMatchObject({
        PRODUCTION_COST_CEILING_USD: 1,
      });
    });

    it('aceita valor decimal recebido como texto', () => {
      const env = parseEnv({ ...FIXTURE, PRODUCTION_COST_CEILING_USD: '0.25' });
      expect(env.PRODUCTION_COST_CEILING_USD).toBe(0.25);
    });

    it.each(['0', '-1', 'Infinity'])('recusa %s citando o nome', (value) => {
      expect(() => parseEnv({ ...FIXTURE, PRODUCTION_COST_CEILING_USD: value })).toThrow(
        /PRODUCTION_COST_CEILING_USD/,
      );
    });

    it('não numérico, barra citando o nome e sem repetir o valor', () => {
      const value = 'teto-nao-numerico';
      expect(() => parseEnv({ ...FIXTURE, PRODUCTION_COST_CEILING_USD: value })).toThrow(
        /PRODUCTION_COST_CEILING_USD/,
      );
      expect(() => parseEnv({ ...FIXTURE, PRODUCTION_COST_CEILING_USD: value })).not.toThrow(
        /teto-nao-numerico/,
      );
    });
  });

  describe('LLM', () => {
    it('usa o modelo da Anthropic por padrão e então exige a chave', () => {
      expect(() => parseEnv({ GENERATOR_SERVICE_TOKEN: TOKEN, DATABASE_URL })).toThrow(
        /LLM_API_KEY/,
      );
      const env = parseEnv({
        GENERATOR_SERVICE_TOKEN: TOKEN,
        BACKOFFICE_URL,
        GENERATOR_TOKEN,
        DATABASE_URL,
        ...STORAGE,
        LLM_API_KEY: 'chave-do-provedor',
      });
      expect(env.LLM_MODEL).toBe('anthropic:claude-haiku-5-5');
      expect(env.LLM_API_KEY).toBe('chave-do-provedor');
    });

    it('fora de fixture, chave vazia conta como ausente', () => {
      expect(() =>
        parseEnv({ ...FIXTURE, LLM_MODEL: 'anthropic:claude-haiku-5-5', LLM_API_KEY: '' }),
      ).toThrow(/LLM_API_KEY/);
    });

    it('em fixture, dispensa a chave', () => {
      expect(parseEnv(FIXTURE).LLM_API_KEY).toBeUndefined();
    });

    it('as chaves da OpenAI e do OpenRouter são opcionais, e vazia conta como ausente', () => {
      const without = parseEnv({ ...FIXTURE, OPENAI_API_KEY: '', OPENROUTER_API_KEY: '' });
      expect(without.OPENAI_API_KEY).toBeUndefined();
      expect(without.OPENROUTER_API_KEY).toBeUndefined();

      const env = parseEnv({
        ...FIXTURE,
        OPENAI_API_KEY: 'chave-da-openai',
        OPENROUTER_API_KEY: 'chave-do-openrouter',
      });
      expect(env.OPENAI_API_KEY).toBe('chave-da-openai');
      expect(env.OPENROUTER_API_KEY).toBe('chave-do-openrouter');
    });

    it('a chave de outro provedor não dispensa a LLM_API_KEY com a Anthropic em LLM_MODEL', () => {
      expect(() =>
        parseEnv({
          ...FIXTURE,
          LLM_MODEL: 'anthropic:claude-haiku-5-5',
          OPENAI_API_KEY: 'chave-da-openai',
          OPENROUTER_API_KEY: 'chave-do-openrouter',
        }),
      ).toThrow(/LLM_API_KEY/);
    });

    it('aceita openai:<modelo> com a OPENAI_API_KEY, sem a LLM_API_KEY', () => {
      const env = parseEnv({
        ...FIXTURE,
        LLM_MODEL: 'openai:gpt-x.1-mini',
        OPENAI_API_KEY: 'chave-da-openai',
      });
      expect(env.LLM_MODEL).toBe('openai:gpt-x.1-mini');
      expect(env.LLM_API_KEY).toBeUndefined();
    });

    it.each([
      ['em LLM_MODEL', { LLM_MODEL: 'openai:gpt-x' }],
      ['em LLM_RECIPE_MODELS', { LLM_RECIPE_MODELS: JSON.stringify({ example: 'openai:gpt-x' }) }],
    ])('openai:<modelo> %s exige a OPENAI_API_KEY, sem repetir o modelo', (_, models) => {
      const parse = () =>
        parseEnv({
          ...FIXTURE,
          ...models,
          LLM_API_KEY: 'chave-da-anthropic',
          OPENAI_API_KEY: '',
        });
      expect(parse).toThrow(/OPENAI_API_KEY/);
      expect(parse).not.toThrow(/gpt-x/);
      expect(parse).not.toThrow(/chave-da-anthropic/);
    });

    it('com modelos dos dois provedores, exige as duas chaves', () => {
      const models = {
        LLM_MODEL: 'anthropic:claude-haiku-5-5',
        LLM_RECIPE_MODELS: JSON.stringify({ example: 'openai:gpt-x' }),
      };
      expect(() => parseEnv({ ...FIXTURE, ...models, OPENAI_API_KEY: 'chave' })).toThrow(
        /LLM_API_KEY/,
      );
      expect(() => parseEnv({ ...FIXTURE, ...models, LLM_API_KEY: 'chave' })).toThrow(
        /OPENAI_API_KEY/,
      );
      expect(
        parseEnv({ ...FIXTURE, ...models, LLM_API_KEY: 'chave', OPENAI_API_KEY: 'chave' })
          .LLM_RECIPE_MODELS,
      ).toEqual({ example: 'openai:gpt-x' });
    });

    describe('OpenRouter', () => {
      const MODEL = 'openrouter:fornecedor/modelo-x';
      const KEY = 'sk-or-chave-do-openrouter';

      it.each([MODEL, 'openrouter:fornecedor/modelo-x.1:variante', 'openrouter:forn_1/modelo_x'])(
        'aceita %s só com a chave do OpenRouter, sem a LLM_API_KEY',
        (model) => {
          const env = parseEnv({ ...FIXTURE, LLM_MODEL: model, OPENROUTER_API_KEY: KEY });
          expect(env.LLM_MODEL).toBe(model);
          expect(env.LLM_API_KEY).toBeUndefined();
        },
      );

      it.each([undefined, ''])(
        'sem a chave (%s), acusa OPENROUTER_API_KEY e não a LLM_API_KEY',
        (key) => {
          const parse = () => parseEnv({ ...FIXTURE, LLM_MODEL: MODEL, OPENROUTER_API_KEY: key });
          expect(parse).toThrow(/OPENROUTER_API_KEY/);
          expect(parse).not.toThrow(/LLM_API_KEY/);
          expect(parse).not.toThrow(/modelo-x/);
        },
      );

      it('a LLM_API_KEY não vale como chave do OpenRouter', () => {
        expect(() =>
          parseEnv({ ...FIXTURE, LLM_MODEL: MODEL, LLM_API_KEY: 'chave-do-provedor' }),
        ).toThrow(/OPENROUTER_API_KEY/);
      });

      it('com uma receita no OpenRouter, exige a chave dele; com outra na Anthropic, as duas', () => {
        const recipes = (models: Record<string, string>) => ({
          ...FIXTURE,
          LLM_RECIPE_MODELS: JSON.stringify(models),
        });
        expect(() => parseEnv(recipes({ example: MODEL }))).toThrow(/OPENROUTER_API_KEY/);
        expect(
          parseEnv({ ...recipes({ example: MODEL }), OPENROUTER_API_KEY: KEY }).LLM_RECIPE_MODELS,
        ).toEqual({ example: MODEL });

        const both = { ...FIXTURE, LLM_MODEL: 'anthropic:claude-haiku-5-5' };
        const mixed = { ...both, LLM_RECIPE_MODELS: JSON.stringify({ example: MODEL }) };
        expect(() => parseEnv(mixed)).toThrow(/LLM_API_KEY.*OPENROUTER_API_KEY/s);
      });

      it.each([
        'openrouter:modelo-sem-fornecedor',
        'openrouter:/modelo',
        'openrouter:fornecedor/',
        'openrouter:fornecedor/modelo:',
        'openrouter:fornecedor/modelo:a:b',
        'openrouter:Fornecedor/Modelo',
      ])('recusa %s citando LLM_MODEL', (model) => {
        expect(() => parseEnv({ ...FIXTURE, LLM_MODEL: model, OPENROUTER_API_KEY: KEY })).toThrow(
          /LLM_MODEL/,
        );
      });
    });

    it('recusa provedor desconhecido sem repetir o valor', () => {
      for (const value of ['gemini:modelo-x', 'openai:', 'openrouter:modelo-x']) {
        const parse = () => parseEnv({ ...FIXTURE, LLM_MODEL: value });
        expect(parse).toThrow(/LLM_MODEL/);
        expect(parse).not.toThrow(/modelo-x/);
      }
    });
  });

  describe('IMAGE_MODEL', () => {
    it('usa fixture por padrão, sem chave de provedor', () => {
      const env = parseEnv({ ...FIXTURE, IMAGE_MODEL: '' });
      expect(env.IMAGE_MODEL).toBe('fixture');
      expect(env.LLM_API_KEY).toBeUndefined();
    });

    it('recusa valor fora do formato aceito sem repetir o valor', () => {
      for (const value of [
        'openai:imagem-x',
        'google:Gemini-X',
        'google:imagen-x',
        'google:gemini-_x',
        'imagem-x',
        'openrouter:modelo-sem-fornecedor',
        'openrouter:/modelo',
        'openrouter:fornecedor/',
        'openrouter:Fornecedor/Modelo',
        'openrouter:fornecedor/modelo com espaço',
      ]) {
        const parse = () => parseEnv({ ...FIXTURE, IMAGE_MODEL: value, IMAGE_API_KEY: IMAGE_KEY });
        expect(parse).toThrow(
          /IMAGE_MODEL: Use fixture, google:gemini-<modelo> ou openrouter:<fornecedor>\/<modelo>/,
        );
        expect(parse).not.toThrow(value);
        expect(parse).not.toThrow(IMAGE_KEY);
      }
    });

    it('aceita google:gemini-<modelo> com a chave de imagem', () => {
      const env = parseEnv({ ...FIXTURE, IMAGE_MODEL: GOOGLE_IMAGE, IMAGE_API_KEY: IMAGE_KEY });
      expect(env.IMAGE_MODEL).toBe(GOOGLE_IMAGE);
      expect(env.IMAGE_API_KEY).toBe(IMAGE_KEY);
    });

    it('fora de fixture, sem a chave ou com ela vazia, acusa IMAGE_API_KEY sem repetir o modelo', () => {
      for (const key of [undefined, '']) {
        const parse = () => parseEnv({ ...FIXTURE, IMAGE_MODEL: GOOGLE_IMAGE, IMAGE_API_KEY: key });
        expect(parse).toThrow(EnvError);
        expect(parse).toThrow(/— IMAGE_API_KEY: Defina IMAGE_API_KEY/);
        expect(parse).not.toThrow(GOOGLE_IMAGE);
      }
    });

    it('a LLM_API_KEY não vale como chave de imagem', () => {
      expect(() =>
        parseEnv({ ...FIXTURE, IMAGE_MODEL: GOOGLE_IMAGE, LLM_API_KEY: 'chave-do-provedor' }),
      ).toThrow(/IMAGE_API_KEY/);
    });

    it.each([OPENROUTER_IMAGE, 'openrouter:black-forest-labs/flux-de-teste_2:beta'])(
      'aceita %s inteiro, com a chave do OpenRouter e sem a IMAGE_API_KEY',
      (model) => {
        const env = parseEnv({
          ...FIXTURE,
          IMAGE_MODEL: model,
          OPENROUTER_API_KEY: OPENROUTER_KEY,
        });
        expect(env.IMAGE_MODEL).toBe(model);
        expect(env.IMAGE_API_KEY).toBeUndefined();
      },
    );

    it('com openrouter:, sem a chave ou com ela vazia, acusa OPENROUTER_API_KEY sem repetir o modelo', () => {
      for (const key of [undefined, '']) {
        const parse = () =>
          parseEnv({ ...FIXTURE, IMAGE_MODEL: OPENROUTER_IMAGE, OPENROUTER_API_KEY: key });
        expect(parse).toThrow(EnvError);
        expect(parse).toThrow(/— OPENROUTER_API_KEY: Defina OPENROUTER_API_KEY/);
        expect(parse).not.toThrow(/IMAGE_API_KEY/);
        expect(parse).not.toThrow(OPENROUTER_IMAGE);
      }
    });

    it('a IMAGE_API_KEY não vale como chave do OpenRouter, e a mensagem não repete o valor dela', () => {
      const parse = () =>
        parseEnv({ ...FIXTURE, IMAGE_MODEL: OPENROUTER_IMAGE, IMAGE_API_KEY: IMAGE_KEY });
      expect(parse).toThrow(/OPENROUTER_API_KEY/);
      expect(parse).not.toThrow(IMAGE_KEY);
    });

    it('a OPENROUTER_API_KEY não vale como chave de imagem do Google', () => {
      const parse = () =>
        parseEnv({ ...FIXTURE, IMAGE_MODEL: GOOGLE_IMAGE, OPENROUTER_API_KEY: OPENROUTER_KEY });
      expect(parse).toThrow(/— IMAGE_API_KEY: Defina IMAGE_API_KEY/);
      expect(parse).not.toThrow(OPENROUTER_KEY);
    });

    it('com o Google ou fixture, não exige a chave do OpenRouter', () => {
      expect(
        parseEnv({ ...FIXTURE, IMAGE_MODEL: GOOGLE_IMAGE, IMAGE_API_KEY: IMAGE_KEY })
          .OPENROUTER_API_KEY,
      ).toBeUndefined();
      expect(parseEnv(FIXTURE).OPENROUTER_API_KEY).toBeUndefined();
    });

    it('em fixture, dispensa a chave de imagem', () => {
      expect(parseEnv(FIXTURE).IMAGE_API_KEY).toBeUndefined();
      expect(parseEnv({ ...FIXTURE, IMAGE_MODEL: 'fixture' }).IMAGE_API_KEY).toBeUndefined();
    });

    it('com o modelo de imagem inválido, não acusa também a chave', () => {
      expect(() => parseEnv({ ...FIXTURE, IMAGE_MODEL: 'openai:imagem-x' })).not.toThrow(
        /IMAGE_API_KEY/,
      );
    });

    it('acusa a chave de imagem junto com outra variável inválida, numa rodada só', () => {
      const parse = () =>
        parseEnv({ ...FIXTURE, IMAGE_MODEL: GOOGLE_IMAGE, GENERATOR_SERVICE_TOKEN: 'curto' });
      expect(parse).toThrow(/GENERATOR_SERVICE_TOKEN/);
      expect(parse).toThrow(/IMAGE_API_KEY/);
    });
  });

  describe('LLM_RECIPE_MODELS', () => {
    const HAIKU = 'anthropic:claude-haiku-5-5';

    it.each([
      ['ausente', undefined],
      ['vazia', ''],
    ])('%s, vira mapa vazio', (_, value) => {
      expect(parseEnv({ ...FIXTURE, LLM_RECIPE_MODELS: value }).LLM_RECIPE_MODELS).toEqual({});
    });

    it('lê o modelo de cada receita', () => {
      const env = parseEnv({
        ...FIXTURE,
        LLM_RECIPE_MODELS: JSON.stringify({ example: HAIKU }),
        LLM_API_KEY: 'chave-do-provedor',
      });
      expect(env.LLM_RECIPE_MODELS).toEqual({ example: HAIKU });
    });

    it.each([
      ['JSON inválido', '{example:', /JSON válido/],
      ['lista em vez de objeto', '["example"]', /objeto/],
      ['receita inexistente', JSON.stringify({ 'receita-secreta': 'fixture' }), /fora do registro/],
      ['modelo inválido', JSON.stringify({ example: 'gemini:modelo-secreto' }), /modelo inválido/],
      ['modelo que não é texto', JSON.stringify({ example: 42 }), /modelo inválido/],
    ])('%s, barra citando o nome e não o valor', (_, value, reason) => {
      let message = '';
      try {
        parseEnv({ ...FIXTURE, LLM_RECIPE_MODELS: value });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/LLM_RECIPE_MODELS: /);
      expect(message).toMatch(reason);
      expect(message).not.toMatch(/secret/);
    });

    it('com LLM_MODEL=fixture e uma receita na Anthropic, exige a chave', () => {
      const env = { ...FIXTURE, LLM_RECIPE_MODELS: JSON.stringify({ example: HAIKU }) };
      expect(() => parseEnv(env)).toThrow(/LLM_API_KEY/);
    });

    it('com tudo em fixture, dispensa a chave', () => {
      const env = parseEnv({
        ...FIXTURE,
        LLM_RECIPE_MODELS: JSON.stringify({ example: 'fixture' }),
      });
      expect(env.LLM_API_KEY).toBeUndefined();
    });

    it('inválida, não acusa a chave pela regra cruzada', () => {
      expect(() => parseEnv({ ...FIXTURE, LLM_RECIPE_MODELS: '{' })).not.toThrow(/LLM_API_KEY/);
    });
  });
});
