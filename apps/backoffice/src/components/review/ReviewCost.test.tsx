// @vitest-environment happy-dom
import type { ArticleCost, ArticleProductionCost } from '@orakel/generator-contract';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ReviewCost } from './ReviewCost.tsx';

// Custo do artigo na revisão (#1125): total e uma linha por etapa em dólares, "custo
// desconhecido" no lugar do zero, o aviso sem produção e o de custo indisponível.

afterEach(cleanup);

const production = (
  overrides: Partial<ArticleProductionCost> & Pick<ArticleProductionCost, 'stages'>,
): ArticleProductionCost => {
  const sum = overrides.stages.reduce(
    (total, stage) => ({
      knownCostUsd: total.knownCostUsd + stage.knownCostUsd,
      runCount: total.runCount + stage.runCount,
      unknownCostRunCount: total.unknownCostRunCount + stage.unknownCostRunCount,
    }),
    { knownCostUsd: 0, runCount: 0, unknownCostRunCount: 0 },
  );
  return {
    productionId: 'p1',
    status: 'completed',
    requestedAt: '2026-12-01T12:00:00Z',
    ...sum,
    ...overrides,
  };
};

const article = (productions: ArticleProductionCost[]): ArticleCost => ({
  siteId: 'exemplo-a',
  contentId: 7,
  productions,
  knownCostUsd: productions.reduce((total, item) => total + item.knownCostUsd, 0),
  runCount: productions.reduce((total, item) => total + item.runCount, 0),
  unknownCostRunCount: productions.reduce((total, item) => total + item.unknownCostRunCount, 0),
});

const stage = (stageId: string, knownCostUsd: number, runCount = 1, unknownCostRunCount = 0) => ({
  stageId,
  attempts: runCount,
  knownCostUsd,
  runCount,
  unknownCostRunCount,
});

/** O Intl separa "US$" do número com espaço inseparável. */
const plain = (text: string | null) => (text ?? '').replace(/\u00a0/g, ' ');
const block = () => screen.getByRole('region', { name: 'Custo da geração' });
const total = () => plain(within(block()).getByText('Total').nextElementSibling!.textContent);
const rows = (name = 'Etapas') =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => plain(item.textContent));

describe('custo do artigo na revisão', () => {
  it('total em US$ e uma linha por etapa, com tentativas e custo; o total é a soma', () => {
    const cost = article([
      production({
        stages: [stage('brief', 0.0012), stage('intro', 0.0034, 2), stage('deliver', 0)],
      }),
    ]);
    render(<ReviewCost cost={{ state: 'cost', cost }} timeZone="UTC" />);

    expect(total()).toBe('US$ 0,0046');
    expect(rows()).toEqual([
      'brief1 tentativaUS$ 0,0012',
      'intro2 tentativasUS$ 0,0034',
      'deliver1 tentativaUS$ 0,00',
    ]);
  });

  it('custo não calculado: "custo desconhecido" na etapa e no total, nunca US$ 0', () => {
    const cost = article([
      production({ stages: [stage('brief', 0, 1, 1), stage('intro', 0, 2, 2)] }),
    ]);
    render(<ReviewCost cost={{ state: 'cost', cost }} timeZone="UTC" />);

    expect(total()).toBe('custo desconhecido');
    expect(rows()).toEqual([
      'brief1 tentativacusto desconhecido',
      'intro2 tentativascusto desconhecido',
    ]);
  });

  it('parte desconhecida: o total soma o conhecido e avisa do resto', () => {
    const cost = article([production({ stages: [stage('brief', 0.01), stage('intro', 0, 1, 1)] })]);
    render(<ReviewCost cost={{ state: 'cost', cost }} timeZone="UTC" />);

    expect(total()).toBe('US$ 0,01 + custo desconhecido');
  });

  it('mais de uma produção: as etapas agrupadas pela data do pedido', () => {
    const cost = article([
      production({ productionId: 'p1', stages: [stage('brief', 0.01)] }),
      production({
        productionId: 'p2',
        requestedAt: '2026-12-02T09:30:00Z',
        stages: [stage('brief', 0.02)],
      }),
    ]);
    render(<ReviewCost cost={{ state: 'cost', cost }} timeZone="UTC" />);

    expect(total()).toBe('US$ 0,03');
    expect(
      within(block())
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      'Produção pedida em 01/12/2026, 12:00 UTC',
      'Produção pedida em 02/12/2026, 09:30 UTC',
    ]);
    expect(rows('Etapas da produção de 02/12/2026, 09:30 UTC')).toEqual([
      'brief1 tentativaUS$ 0,02',
    ]);
  });

  it('sem produção no motor: diz que não há custo de geração registrado', () => {
    render(<ReviewCost cost={{ state: 'none' }} timeZone="UTC" />);
    expect(within(block()).getByText(/Não há custo de geração registrado/)).toBeTruthy();
    expect(within(block()).queryByText('Total')).toBeNull();
  });

  it('motor fora do ar ou não configurado: avisa que o custo está indisponível', () => {
    render(<ReviewCost cost={{ state: 'unavailable' }} timeZone="UTC" />);
    expect(within(block()).getByText(/Custo indisponível/)).toBeTruthy();
    expect(within(block()).queryByText('Total')).toBeNull();
  });
});
