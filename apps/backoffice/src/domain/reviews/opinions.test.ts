import { describe, expect, it } from 'vitest';

import type { Opinion, OpinionPoint } from './opinion.ts';
import { opinionOutlook } from './opinions.ts';

// Resultado do parecer na fila de revisão (#774): a redução da avaliação a uma palavra.

const point = (verdict: 'atende' | 'nao_atende' | 'inconclusivo'): OpinionPoint => ({
  verdict,
  justification: 'Justificativa.',
  excerpts: ['Trecho.'],
});

const ready = (opinion: Partial<Opinion>) =>
  opinionOutlook({
    valor_original: point('atende'),
    politicas_anuncios_afiliados: point('atende'),
    linha_editorial: point('atende'),
    ...opinion,
  });

describe('opinionOutlook', () => {
  it('todos os pontos atendem: favorável', () => {
    expect(ready({})).toBe('favoravel');
  });

  it('a linha editorial não avaliada não pesa: favorável', () => {
    expect(ready({ linha_editorial: { verdict: 'nao_avaliado' } })).toBe('favoravel');
  });

  it('um ponto que não atende: com ressalvas', () => {
    expect(ready({ politicas_anuncios_afiliados: point('nao_atende') })).toBe('com_ressalvas');
  });

  it('um ponto inconclusivo: com ressalvas', () => {
    expect(ready({ valor_original: point('inconclusivo') })).toBe('com_ressalvas');
  });

  it('sem avaliação do motor: ausente', () => {
    expect(opinionOutlook(null)).toBe('ausente');
  });
});
