import { describe, expect, it } from 'vitest';
import { EnvError, parseEnv } from './env.ts';

const TOKEN = 'token-do-backoffice-para-o-motor-0001';

describe('parseEnv', () => {
  it('aplica os padrões de porta e versão', () => {
    expect(parseEnv({ GENERATOR_SERVICE_TOKEN: TOKEN })).toEqual({
      GENERATOR_PORT: 3100,
      GENERATOR_VERSION: 'local',
      GENERATOR_SERVICE_TOKEN: TOKEN,
    });
  });

  it('converte a porta recebida como texto', () => {
    const env = parseEnv({ GENERATOR_SERVICE_TOKEN: TOKEN, GENERATOR_PORT: '4000' });
    expect(env.GENERATOR_PORT).toBe(4000);
  });

  it('cita a variável ausente', () => {
    expect(() => parseEnv({})).toThrow(EnvError);
    expect(() => parseEnv({})).toThrow(/GENERATOR_SERVICE_TOKEN/);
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
});
