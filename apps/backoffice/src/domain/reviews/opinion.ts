// Formato do parecer da revisão (workspace#94): os pontos subjetivos e os vereditos. Desde a
// workspace#188 o parecer vem só da avaliação do motor (workspace#172), que usa estas mesmas
// chaves; o Backoffice não chama mais o modelo. O parecer só informa: nunca aprova, devolve nem
// barra (RN-GEN-02).

/** Pontos subjetivos do parecer, com o rótulo que a revisão mostra. */
export const OPINION_POINTS = [
  {
    key: 'valor_original',
    label: 'Valor original: informação, análise ou experiência que não é só paráfrase das fontes',
  },
  {
    key: 'politicas_anuncios_afiliados',
    label: 'Conforme as políticas de conteúdo dos programas de anúncios e afiliados',
  },
  {
    key: 'linha_editorial',
    label: 'Aderente à linha editorial do site, descrita no contexto editorial',
  },
] as const;

export type OpinionPointKey = (typeof OPINION_POINTS)[number]['key'];

/** Veredito de um ponto: `nao_avaliado` marca o que não foi avaliado (sem contexto editorial). */
export type OpinionVerdict = EvaluatedPoint['verdict'] | 'nao_avaliado';

export type EvaluatedPoint = {
  verdict: 'atende' | 'nao_atende' | 'inconclusivo';
  justification: string;
  excerpts: string[];
};
export type OpinionPoint = EvaluatedPoint | { verdict: 'nao_avaliado' };
export type Opinion = Record<OpinionPointKey, OpinionPoint>;
