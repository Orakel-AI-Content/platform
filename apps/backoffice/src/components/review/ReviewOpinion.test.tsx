// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { ArticleAssessment } from '@orakel/generator-contract';

import type { Opinion } from '@/domain/reviews/opinion.ts';

import { ReviewOpinion, type OpinionPointLabel } from './ReviewOpinion.tsx';

// Parecer automático na revisão (workspace#94): os pontos com veredito, justificativa e trechos
// quando pronto; um aviso em texto quando pendente, com falha ou ausente. Com a avaliação do
// motor (workspace#172), "Avaliação automática": nota, motivos por critério, os três pontos e os
// sinais de manipulação, e a origem da herdada.

afterEach(cleanup);

const points: OpinionPointLabel[] = [
  { key: 'valor_original', label: 'Valor original' },
  { key: 'politicas_anuncios_afiliados', label: 'Políticas de anúncios e afiliados' },
  { key: 'linha_editorial', label: 'Linha editorial' },
];

const opinion: Opinion = {
  valor_original: {
    verdict: 'atende',
    justification: 'Traz uma comparação própria.',
    excerpts: ['comparamos os três modelos', 'na nossa medição'],
  },
  politicas_anuncios_afiliados: {
    verdict: 'nao_atende',
    justification: 'Promete ganho garantido.',
    excerpts: ['lucro garantido'],
  },
  linha_editorial: { verdict: 'nao_avaliado' },
};

const section = () => screen.getByRole('region', { name: 'Parecer automático' });
const pointRow = (label: string) => within(section()).getByText(label).closest('li') as HTMLElement;

describe('parecer automático', () => {
  it('pronto: cada ponto com rótulo, veredito, justificativa e trechos citados', () => {
    render(<ReviewOpinion state={{ state: 'pronto', opinion }} points={points} />);

    const original = pointRow('Valor original');
    expect(within(original).getByText('Atende')).toBeTruthy();
    expect(within(original).getByText('Traz uma comparação própria.')).toBeTruthy();
    const excerpts = within(original).getByRole('list', { name: 'Trechos citados' });
    expect(
      within(excerpts)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['comparamos os três modelos', 'na nossa medição']);

    const policies = pointRow('Políticas de anúncios e afiliados');
    expect(within(policies).getByText('Não atende')).toBeTruthy();
    expect(within(policies).getByText('Promete ganho garantido.')).toBeTruthy();
    expect(within(policies).getByText('lucro garantido')).toBeTruthy();
  });

  it('pronto: ponto não avaliado mostra o motivo, sem justificativa nem trechos', () => {
    render(<ReviewOpinion state={{ state: 'pronto', opinion }} points={points} />);

    const line = pointRow('Linha editorial');
    expect(within(line).getByText('Não avaliado')).toBeTruthy();
    expect(within(line).getByText(/não tem contexto editorial/)).toBeTruthy();
    expect(within(line).queryByRole('list', { name: 'Trechos citados' })).toBeNull();
  });

  it.each([
    ['pendente', /Parecer em preparação/],
    ['falha', /Não foi possível fazer o parecer/],
    ['ausente', /não tem parecer/],
  ] as const)('%s: aviso em texto, sem os pontos', (state, notice) => {
    render(
      <ReviewOpinion
        state={state === 'falha' ? { state, issues: [] } : { state }}
        points={points}
      />,
    );

    expect(within(section()).getByText(notice)).toBeTruthy();
    expect(within(section()).queryByText('Valor original')).toBeNull();
  });
});

const assessment: ArticleAssessment = {
  score: 3,
  criteria: {
    estrutura_blocos: 'Blocos bem divididos.',
    tamanho: 'Curto para o tema.',
    valor_original: 'Pouca análise própria.',
    trechos_repetidos: 'Nenhum trecho repetido.',
    links_internos: 'Dois links internos do site.',
  },
  opinion,
  manipulationSignals: [],
};

const assessmentSection = () => screen.getByRole('region', { name: 'Avaliação automática' });

describe('avaliação automática', () => {
  it('mostra a nota, um motivo por critério e os três pontos do parecer', () => {
    render(
      <ReviewOpinion
        state={{ state: 'ausente' }}
        points={points}
        assessment={{ assessment, copiedFromVersion: null }}
      />,
    );

    const card = assessmentSection();
    expect(screen.queryByRole('region', { name: 'Parecer automático' })).toBeNull();
    expect(within(card).getByText('Nota 3 de 5 (baixa)')).toBeTruthy();
    const criteria = within(card).getByRole('region', { name: 'Motivos por critério' });
    expect(
      within(criteria)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual([
      'Estrutura de blocos',
      'Tamanho',
      'Valor original',
      'Trechos repetidos de outras páginas do site',
      'Links internos',
    ]);
    expect(
      within(criteria)
        .getAllByRole('definition')
        .map((item) => item.textContent),
    ).toEqual([
      'Blocos bem divididos.',
      'Curto para o tema.',
      'Pouca análise própria.',
      'Nenhum trecho repetido.',
      'Dois links internos do site.',
    ]);
    const opinionPart = within(card).getByRole('region', { name: 'Parecer' });
    const original = within(opinionPart).getByText('Valor original').closest('li') as HTMLElement;
    expect(within(original).getByText('Atende')).toBeTruthy();
    expect(within(original).getByText('Traz uma comparação própria.')).toBeTruthy();
    expect(within(opinionPart).getByText('Não atende')).toBeTruthy();
    expect(within(opinionPart).getByText('Não avaliado')).toBeTruthy();
    expect(within(card).queryByText(/herdada/)).toBeNull();
  });

  it('nota 4 ou mais não é marcada como baixa', () => {
    render(
      <ReviewOpinion
        state={{ state: 'ausente' }}
        points={points}
        assessment={{ assessment: { ...assessment, score: 4 }, copiedFromVersion: null }}
      />,
    );

    expect(within(assessmentSection()).getByText('Nota 4 de 5')).toBeTruthy();
  });

  it('sem sinais de manipulação, diz que nenhum foi encontrado', () => {
    render(
      <ReviewOpinion
        state={{ state: 'ausente' }}
        points={points}
        assessment={{ assessment, copiedFromVersion: null }}
      />,
    );

    const card = assessmentSection();
    expect(within(card).getByText('Nenhum sinal de manipulação encontrado.')).toBeTruthy();
    expect(within(card).queryByRole('list', { name: 'Sinais de manipulação' })).toBeNull();
  });

  it('com sinais de manipulação, lista cada um com os trechos em destaque', () => {
    const signals = [
      { description: 'Promove uma loja fora de contexto.', excerpts: ['compre na loja X'] },
      { description: 'Link para domínio estranho.', excerpts: ['veja em x.example'] },
    ];
    render(
      <ReviewOpinion
        state={{ state: 'ausente' }}
        points={points}
        assessment={{
          assessment: { ...assessment, manipulationSignals: signals },
          copiedFromVersion: null,
        }}
      />,
    );

    const card = assessmentSection();
    const list = within(card).getByRole('list', { name: 'Sinais de manipulação' });
    const items = within(list)
      .getAllByRole('listitem')
      .filter((item) => item.parentElement === list);
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText('Promove uma loja fora de contexto.')).toBeTruthy();
    expect(within(items[0]!).getByText('compre na loja X')).toBeTruthy();
    expect(within(items[1]!).getByText('veja em x.example')).toBeTruthy();
    expect(within(card).queryByText('Nenhum sinal de manipulação encontrado.')).toBeNull();
  });

  it('herdada: diz de qual versão veio', () => {
    render(
      <ReviewOpinion
        state={{ state: 'ausente' }}
        points={points}
        assessment={{ assessment, copiedFromVersion: 2 }}
      />,
    );

    expect(within(assessmentSection()).getByText(/Avaliação herdada da versão 2/)).toBeTruthy();
  });

  it('sem avaliação, o parecer antigo continua como antes', () => {
    render(
      <ReviewOpinion state={{ state: 'pronto', opinion }} points={points} assessment={null} />,
    );

    expect(section()).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Avaliação automática' })).toBeNull();
  });
});
