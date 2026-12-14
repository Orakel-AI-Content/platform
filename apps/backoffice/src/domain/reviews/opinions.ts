import type { Opinion } from './opinion.ts';

// Resultado do parecer da revisão. Desde a workspace#188 o parecer vem só da avaliação do motor
// (workspace#172): a versão sem ela (escrita ou editada à mão, ou da geração antiga) fica
// `ausente`. O parecer só informa: nunca aprova, devolve nem impede a aprovação uma a uma.

/**
 * Resultado do parecer em uma palavra, para a fila de revisão (#774) e a elegibilidade do lote
 * (#775): `favoravel`, `com_ressalvas` ou `ausente` (a versão não tem avaliação do motor).
 */
export type OpinionOutlook = 'favoravel' | 'com_ressalvas' | 'ausente';

/**
 * Reduz o parecer ao resultado da fila; `null` é a versão sem avaliação. É favorável quando todo
 * ponto avaliado atende; `nao_avaliado` (o site sem contexto editorial) não pesa, e qualquer
 * `nao_atende` ou `inconclusivo` deixa o parecer com ressalvas.
 */
export function opinionOutlook(opinion: Opinion | null): OpinionOutlook {
  if (opinion === null) return 'ausente';
  const reserved = Object.values(opinion).some(
    (point) => point.verdict === 'nao_atende' || point.verdict === 'inconclusivo',
  );
  return reserved ? 'com_ressalvas' : 'favoravel';
}
