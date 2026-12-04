// @vitest-environment happy-dom
import type { SiteGeneration } from '@orakel/generator-contract';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GenerationCostHeader } from './GenerationCostHeader.tsx';
import { GenerationCostSummary } from './GenerationCostSummary.tsx';
import { GenerationCostTable } from './GenerationCostTable.tsx';
import { formatCostMonth, formatUsd, lineCost, unknownRunsText } from './generationCost.ts';

// Tela "Custo da geração" (workspace#167): custo em dólares, "custo desconhecido" no lugar de
// zero, o artigo como uma linha com a soma das etapas (o interrompido com o motivo) e a geração
// assistida como uma linha por execução.

vi.mock('next/navigation', () => ({
  usePathname: () => '/sites/exemplo-a/custos',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: () => undefined }),
}));

afterEach(cleanup);

const stopped: SiteGeneration = {
  kind: 'article_production',
  status: 'stopped',
  stopReason: 'cost_ceiling',
  productionId: '9',
  pipelineId: 'article',
  contentId: null,
  startedAt: '2026-12-02T10:00:00.000Z',
  knownCostUsd: 0.25,
  runCount: 4,
  unknownCostRunCount: 0,
};

const assisted: SiteGeneration = {
  kind: 'recipe_run',
  runId: '42',
  recipe: { id: 'site-profile', version: 1 },
  outcome: { status: 'succeeded' },
  costUsd: 0.0123,
  startedAt: '2026-12-01T00:30:00.000Z',
};

const unknown: SiteGeneration = { ...assisted, runId: '43', costUsd: null };

describe('formatação', () => {
  it('dólares sem conversão, mês por extenso e a contagem de custo desconhecido', () => {
    expect(formatUsd(0.0123)).toBe('US$ 0,0123');
    expect(formatUsd(1.5)).toBe('US$ 1,50');
    expect(formatCostMonth('2026-12')).toBe('dezembro de 2026');
    expect(unknownRunsText(1)).toBe('1 execução com custo desconhecido');
    expect(unknownRunsText(3)).toBe('3 execuções com custo desconhecido');
  });

  it('custo da linha: desconhecido só quando nenhuma execução tem custo', () => {
    expect(lineCost(unknown)).toEqual({ knownUsd: null, unknownRuns: 1 });
    expect(lineCost({ ...stopped, knownCostUsd: 0, unknownCostRunCount: 4 })).toEqual({
      knownUsd: null,
      unknownRuns: 4,
    });
    expect(lineCost({ ...stopped, unknownCostRunCount: 1 })).toEqual({
      knownUsd: 0.25,
      unknownRuns: 1,
    });
  });
});

describe('GenerationCostSummary', () => {
  it('total do mês, os totais por tipo e quantas execuções ficaram fora da soma', () => {
    render(
      <GenerationCostSummary
        month="dezembro de 2026"
        total={{ knownCostUsd: 0.2623, runCount: 6, unknownCostRunCount: 1 }}
        kinds={[
          { kind: 'Artigo', knownCostUsd: 0.25, runCount: 4, unknownCostRunCount: 0 },
          { kind: 'Perfil do site', knownCostUsd: 0.0123, runCount: 2, unknownCostRunCount: 1 },
        ]}
      />,
    );
    expect(screen.getByTestId('generation-cost-total').textContent).toBe('US$ 0,2623');
    screen.getByText('Fora da soma: 1 execução com custo desconhecido.');
    const kinds = within(screen.getByRole('list', { name: 'Por tipo de conteúdo' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(kinds).toEqual([
      'ArtigoUS$ 0,25',
      'Perfil do siteUS$ 0,0123+ 1 execução com custo desconhecido',
    ]);
  });

  it('sem custo desconhecido, sem a nota', () => {
    render(
      <GenerationCostSummary
        month="dezembro de 2026"
        total={{ knownCostUsd: 0.25, runCount: 4, unknownCostRunCount: 0 }}
        kinds={[{ kind: 'Artigo', knownCostUsd: 0.25, runCount: 4, unknownCostRunCount: 0 }]}
      />,
    );
    expect(screen.queryByText(/Fora da soma/)).toBeNull();
  });
});

describe('GenerationCostTable', () => {
  it('uma linha por geração, com data em UTC, tipo, estado, custo e o botão de detalhe', () => {
    render(
      <GenerationCostTable
        rows={[
          { generation: stopped, kind: 'Artigo' },
          { generation: assisted, kind: 'Perfil do site' },
          { generation: unknown, kind: 'Outros' },
        ]}
        loadDetail={vi.fn()}
      />,
    );
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const cells = rows.map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    );
    expect(cells[0]).toEqual([
      '02/12/2026, 10:00 UTC',
      'Artigo',
      'Interrompidateto de custo atingido',
      'US$ 0,25',
      '',
    ]);
    // 00:30 UTC do dia 1 não volta para novembro.
    expect(cells[1]).toEqual([
      '01/12/2026, 00:30 UTC',
      'Perfil do site',
      'Concluída',
      'US$ 0,0123',
      '',
    ]);
    expect(cells[2]?.[1]).toBe('Outros');
    expect(cells[2]?.[3]).toBe('custo desconhecido');
  });
});

describe('GenerationCostHeader', () => {
  it('título da tela e o mês escolhido no seletor', () => {
    render(
      <GenerationCostHeader
        titleId="t"
        months={['2026-12', '2026-11']}
        selectedMonth="2026-11"
        currentMonth="2026-12"
      />,
    );
    screen.getByRole('heading', { level: 1, name: 'Custo da geração' });
    screen.getByText('novembro de 2026');
    screen.getByLabelText('Mês:');
  });
});
