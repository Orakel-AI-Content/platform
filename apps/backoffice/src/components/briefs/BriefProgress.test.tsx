// @vitest-environment happy-dom
import type { ProductionProgress } from '@orakel/generator-contract';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { BriefProgress } from './BriefProgress.tsx';

// Cartão "Andamento" da página da pauta (workspace#174, R1 e R3): as etapas na ordem do motor,
// com o estado de cada uma dito em texto; na parada, a etapa em erro com o motivo; sem o
// andamento, o aviso e o motivo gravado.

afterEach(cleanup);

const base = {
  productionId: 'prod-1',
  siteId: 'exemplo-a',
  pipelineId: 'article',
  stages: ['research', 'write', 'seo', 'image-plan', 'images', 'assess', 'deliver'],
  contentId: null,
};

const RUNNING: ProductionProgress = {
  ...base,
  status: 'running',
  completedStages: ['research'],
  currentStage: 'write',
};

const items = () =>
  within(screen.getByRole('list', { name: 'Etapas da produção' })).getAllByRole('listitem');

/** O texto do item como o leitor de tela o lê: sem o que é `aria-hidden`. */
const spokenText = (item: HTMLElement) => {
  const clone = item.cloneNode(true) as HTMLElement;
  for (const hidden of clone.querySelectorAll('[aria-hidden="true"], [aria-hidden=""]')) {
    hidden.remove();
  }
  return clone.textContent;
};

const current = () => items().map((item) => item.getAttribute('aria-current'));

describe('cartão Andamento', () => {
  it('em curso, lista as etapas na ordem do motor: concluídas, a atual e as que faltam', () => {
    render(<BriefProgress progress={RUNNING} stopReason={null} />);

    expect(screen.getByRole('heading', { level: 2, name: 'Andamento' })).not.toBeNull();
    expect(screen.getByRole('list', { name: 'Etapas da produção' }).tagName).toBe('OL');
    expect(items().map(spokenText)).toEqual([
      'Pesquisa (concluída)',
      'EscritaEm andamento (atual)',
      'SEO (pendente)',
      'Plano de imagens (pendente)',
      'Imagens (pendente)',
      'Avaliação (pendente)',
      'Entrega (pendente)',
    ]);
    expect(current()).toEqual([null, 'step', null, null, null, null, null]);
  });

  it('o estado sai das etapas concluídas, não da posição, e a etapa sem rótulo aparece com o id', () => {
    render(
      <BriefProgress
        progress={{
          ...base,
          status: 'running',
          stages: ['research', 'nova-etapa', 'write'],
          completedStages: ['nova-etapa'],
          currentStage: 'research',
        }}
        stopReason={null}
      />,
    );

    expect(items().map(spokenText)).toEqual([
      'PesquisaEm andamento (atual)',
      'nova-etapa (concluída)',
      'Escrita (pendente)',
    ]);
  });

  it('na fila do motor, todas as etapas pendentes e o aviso de que ainda não começou', () => {
    render(
      <BriefProgress
        progress={{ ...base, status: 'queued', completedStages: [], currentStage: null }}
        stopReason={null}
      />,
    );

    expect(screen.getByText(/na fila do motor/)).not.toBeNull();
    expect(items().map(spokenText)).toEqual(
      ['Pesquisa', 'Escrita', 'SEO', 'Plano de imagens', 'Imagens', 'Avaliação', 'Entrega'].map(
        (label) => `${label} (pendente)`,
      ),
    );
    expect(current().every((value) => value === null)).toBe(true);
  });

  it('entregue, todas as etapas concluídas e nenhuma atual', () => {
    render(
      <BriefProgress
        progress={{
          ...base,
          status: 'completed',
          completedStages: base.stages,
          currentStage: null,
          contentId: 42,
        }}
        stopReason={null}
      />,
    );

    expect(items()).toHaveLength(7);
    for (const item of items()) expect(spokenText(item)).toMatch(/ \(concluída\)$/);
    expect(current().every((value) => value === null)).toBe(true);
    expect(screen.queryByText(/na fila do motor/)).toBeNull();
  });

  it('parada, a etapa em que parou fica em erro, com o motivo que o motor informou', () => {
    render(
      <BriefProgress
        progress={{
          ...base,
          status: 'stopped',
          completedStages: ['research', 'write'],
          currentStage: null,
          stopReason: 'cost_ceiling',
          stoppedAtStage: 'seo',
        }}
        stopReason="stalled"
      />,
    );

    expect(items().map(spokenText)).toEqual([
      'Pesquisa (concluída)',
      'Escrita (concluída)',
      'SEOParou aqui: teto de custo atingido (com erro)',
      'Plano de imagens (pendente)',
      'Imagens (pendente)',
      'Avaliação (pendente)',
      'Entrega (pendente)',
    ]);
    expect(current().every((value) => value === null)).toBe(true);
  });

  it('sem o andamento, avisa que está indisponível e não lista etapas', () => {
    render(<BriefProgress progress={null} stopReason={null} />);

    expect(screen.getByText('Andamento indisponível')).not.toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByText(/Motivo da parada/)).toBeNull();
  });

  it('sem o andamento, na parada, mostra o motivo gravado na pauta', () => {
    render(<BriefProgress progress={null} stopReason="stalled" />);

    expect(screen.getByText('Andamento indisponível')).not.toBeNull();
    expect(screen.getByText('Motivo da parada: sem progresso no prazo.')).not.toBeNull();
  });
});
