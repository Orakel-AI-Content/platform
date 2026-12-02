import type { ErrorEvent } from '@orakel/monitoring/sentry';
import { scrubEvent } from '@orakel/monitoring/sentry';
import { describe, expect, it } from 'vitest';

import { FixedMessageError, generatorEventFilter, OMITTED_MESSAGE } from './sentry.ts';

// O que nunca pode chegar ao Sentry: o pedido da produção, o prompt e a chave do provedor.
const LLM_API_KEY = 'sk-ant-chave-do-provedor-0001';
const PAUTA = 'Pauta secreta: lançamento do produto X';
const ANEXO = 'Conteúdo do anexo confidencial';
const PERFIL = 'Perfil editorial: tom irreverente';
const PROMPT = 'Escreva o artigo a partir da pauta';
const FORBIDDEN = [LLM_API_KEY, PAUTA, ANEXO, PERFIL, PROMPT];

const JOB_PAYLOAD = { productionId: 'p-1', stage: 'draft', brief: PAUTA, attachments: [ANEXO] };

/** Evento como o Sentry monta para um erro do provedor com `cause`, antes do beforeSend. */
function providerFailureEvent(): ErrorEvent {
  return {
    type: undefined,
    message: `falhou: ${PROMPT}`,
    logentry: { message: `falhou: ${PROMPT}` },
    exception: {
      values: [
        {
          type: 'TypeError',
          value: `x-api-key ${LLM_API_KEY} recusada`,
          stacktrace: { frames: [{ function: 'call', vars: { prompt: PROMPT } }] },
        },
        {
          type: 'AI_APICallError',
          value: `Bad request: ${JSON.stringify({ system: PERFIL, prompt: `${PROMPT} ${PAUTA}` })}`,
          stacktrace: { frames: [{ function: 'runStage', vars: { payload: JOB_PAYLOAD } }] },
        },
      ],
    },
    breadcrumbs: [{ category: 'console', message: `pauta: ${PAUTA}` }],
    extra: { jobId: '42', attempts: 3, maxAttempts: 3, payload: JOB_PAYLOAD },
    tags: { part: 'generator', task: 'run-stage' },
    request: { method: 'POST', url: 'http://generator/v1/productions', data: JOB_PAYLOAD },
  };
}

/** O mesmo encadeamento do beforeSend do motor: o scrubEvent do pacote e o filtro do motor. */
const beforeSend = (event: ErrorEvent, originalException: unknown) =>
  generatorEventFilter(scrubEvent(event), { originalException });

describe('generatorEventFilter', () => {
  it('não envia o payload do job, o pedido, o prompt nem a chave, nem quando vêm na mensagem', () => {
    const error = new Error(`Bad request: ${PROMPT} ${PAUTA}`, { cause: new Error(LLM_API_KEY) });
    const sent = JSON.stringify(beforeSend(providerFailureEvent(), error));

    for (const text of FORBIDDEN) expect(sent).not.toContain(text);
    expect(sent).not.toContain('payload');
  });

  it('mantém o tipo, o stack, as marcas e os extras da falha de job', () => {
    const sent = beforeSend(providerFailureEvent(), new Error('x'));

    expect(sent.exception?.values?.map((value) => [value.type, value.value])).toEqual([
      ['TypeError', OMITTED_MESSAGE],
      ['AI_APICallError', OMITTED_MESSAGE],
    ]);
    expect(sent.exception?.values?.[1]?.stacktrace?.frames).toEqual([{ function: 'runStage' }]);
    expect(sent.tags).toEqual({ part: 'generator', task: 'run-stage' });
    expect(sent.extra).toEqual({ jobId: '42', attempts: 3, maxAttempts: 3 });
    expect(sent.breadcrumbs).toBeUndefined();
    expect(sent.logentry).toBeUndefined();
    expect(sent.message).toBe(OMITTED_MESSAGE);
  });

  it('mantém a mensagem fixa do erro de teste, e só a dele', () => {
    const event = providerFailureEvent();
    const top = event.exception?.values?.at(-1);
    if (top) {
      top.type = 'FixedMessageError';
      top.value = 'Erro de teste de diagnóstico';
    }

    const sent = beforeSend(event, new FixedMessageError('Erro de teste de diagnóstico'));

    expect(sent.exception?.values?.map((value) => value.value)).toEqual([
      OMITTED_MESSAGE,
      'Erro de teste de diagnóstico',
    ]);
  });

  it('não muda evento sem exceção nem extras além da mensagem', () => {
    const sent = generatorEventFilter({ type: undefined }, {});
    expect(sent).toEqual({ type: undefined });
  });
});
