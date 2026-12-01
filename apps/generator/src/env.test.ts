import { describe, expect, it } from 'vitest';
import { EnvError, parseEnv } from './env.ts';

const TOKEN = 'token-do-backoffice-para-o-motor-0001';
const DATABASE_URL = 'postgres://orakel:senha-do-banco@postgres:5432/orakel';
const FIXTURE = { GENERATOR_SERVICE_TOKEN: TOKEN, DATABASE_URL, LLM_MODEL: 'fixture' };

describe('parseEnv', () => {
  it('aplica os padrões de porta e versão', () => {
    expect(parseEnv(FIXTURE)).toEqual({
      GENERATOR_PORT: 3100,
      GENERATOR_VERSION: 'local',
      GENERATOR_SERVICE_TOKEN: TOKEN,
      DATABASE_URL,
      LLM_MODEL: 'fixture',
    });
  });

  it('converte a porta recebida como texto', () => {
    const env = parseEnv({ ...FIXTURE, GENERATOR_PORT: '4000' });
    expect(env.GENERATOR_PORT).toBe(4000);
  });

  it('cita a variável ausente', () => {
    expect(() => parseEnv({})).toThrow(EnvError);
    expect(() => parseEnv({})).toThrow(/GENERATOR_SERVICE_TOKEN/);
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

  describe('LLM', () => {
    it('usa o modelo da Anthropic por padrão e então exige a chave', () => {
      expect(() => parseEnv({ GENERATOR_SERVICE_TOKEN: TOKEN, DATABASE_URL })).toThrow(
        /LLM_API_KEY/,
      );
      const env = parseEnv({
        GENERATOR_SERVICE_TOKEN: TOKEN,
        DATABASE_URL,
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

    it('recusa provedor desconhecido sem repetir o valor', () => {
      expect(() => parseEnv({ ...FIXTURE, LLM_MODEL: 'openai:gpt-x' })).toThrow(/LLM_MODEL/);
      expect(() => parseEnv({ ...FIXTURE, LLM_MODEL: 'openai:gpt-x' })).not.toThrow(/gpt-x/);
    });
  });
});
