// @vitest-environment happy-dom
import type { ArticleProductionCost, Run, SiteGeneration } from '@orakel/generator-contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import Modal from 'react-modal';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_ELEMENT_ID } from '@/components/ui/utils/modalApp';
import type { GenerationDetail } from '@/domain/generation/generation-detail.ts';

import { formatDuration, generationRef } from './GenerationCostDrawer.tsx';
import { GenerationCostTable, type GenerationCostRow } from './GenerationCostTable.tsx';

// Detalhe de uma geração na tela "Custo da geração" (#1127): a geração assistida com receita,
// modelo, tokens, custo, duração, desfecho e a instrução extra; o artigo com as etapas, o total e
// a instrução extra do pedido; o artigo sem conteúdo entregue só com o que a linha traz, sem
// chamar o motor; o motor fora do ar com o aviso, e o foco de volta ao botão da linha.

const assisted: SiteGeneration = {
  kind: 'recipe_run',
  runId: '42',
  recipe: { id: 'site-profile', version: 3 },
  outcome: { status: 'succeeded' },
  costUsd: 0.0123,
  startedAt: '2026-12-01T00:30:00.000Z',
};

const delivered: SiteGeneration = {
  kind: 'article_production',
  status: 'completed',
  productionId: 'p2',
  pipelineId: 'article',
  contentId: 7,
  startedAt: '2026-12-02T10:00:00.000Z',
  knownCostUsd: 0.05,
  runCount: 3,
  unknownCostRunCount: 1,
};

const stopped: SiteGeneration = {
  kind: 'article_production',
  status: 'stopped',
  stopReason: 'cost_ceiling',
  productionId: 'p9',
  pipelineId: 'article',
  contentId: null,
  startedAt: '2026-12-03T10:00:00.000Z',
  knownCostUsd: 0.25,
  runCount: 4,
  unknownCostRunCount: 0,
};

const run: Run = {
  id: '42',
  source: { siteId: 'exemplo-a' },
  recipe: { id: 'site-profile', version: 3 },
  inputs: {
    mode: 'generate',
    profile: { theme_audience: 'segredo do perfil' },
    extraInstructions: 'Tom leve.',
  },
  model: 'claude-sonnet-5-5',
  usage: { inputTokens: 1200, outputTokens: 300 },
  costUsd: 0.0123,
  durationMs: 4200,
  startedAt: '2026-12-01T00:30:00.000Z',
  outcome: { status: 'succeeded' },
};

const production: ArticleProductionCost = {
  productionId: 'p2',
  status: 'completed',
  requestedAt: '2026-12-02T10:00:00.000Z',
  extraInstructions: 'Cite as fontes.',
  stages: [
    { stageId: 'draft', attempts: 1, knownCostUsd: 0.03, runCount: 1, unknownCostRunCount: 0 },
    { stageId: 'review', attempts: 2, knownCostUsd: 0.02, runCount: 2, unknownCostRunCount: 1 },
  ],
  knownCostUsd: 0.05,
  runCount: 3,
  unknownCostRunCount: 1,
};

const ROWS: GenerationCostRow[] = [
  { generation: assisted, kind: 'Perfil do site' },
  { generation: delivered, kind: 'Artigo' },
  { generation: stopped, kind: 'Artigo' },
];

vi.mock('next/navigation', () => ({
  usePathname: () => '/sites/exemplo-a/custos',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: () => undefined }),
}));

let app: HTMLElement;

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(() => {
  app = document.createElement('div');
  app.id = APP_ELEMENT_ID;
  document.body.append(app);
  Modal.setAppElement(app);
});
afterEach(async () => {
  cleanup();
  await waitFor(() => expect(document.querySelector('.drawer-portal')).toBeNull());
  app.remove();
});

/** Texto sem o espaço não separável que o `Intl` põe na moeda. */
const plain = (text: string | null | undefined) => (text ?? '').replace(/\u00a0/g, ' ');

function fields(dialog: HTMLElement) {
  return Object.fromEntries(
    within(dialog)
      .getAllByRole('term')
      .map((term) => [term.textContent, plain(term.nextElementSibling?.textContent)]),
  );
}

async function open(load: (ref: unknown) => Promise<GenerationDetail | null>, at: string) {
  render(<GenerationCostTable rows={ROWS} loadDetail={load} />, { container: app });
  const button = screen.getByRole('button', { name: `Ver detalhe da geração de ${at}` });
  await userEvent.click(button);
  return { button, dialog: screen.getByRole('dialog') };
}

describe('generationRef e formatDuration', () => {
  it('a linha vira o que o motor consulta; o artigo sem conteúdo não consulta', () => {
    expect(generationRef(assisted)).toEqual({ kind: 'recipe_run', runId: '42' });
    expect(generationRef(delivered)).toEqual({
      kind: 'article_production',
      productionId: 'p2',
      contentId: 7,
    });
    expect(generationRef(stopped)).toBeNull();
    expect(formatDuration(4200)).toBe('4,2 s');
  });
});

describe('GenerationCostDrawer', () => {
  it('geração assistida: receita e versão, modelo, tokens, custo, duração, desfecho e instrução extra', async () => {
    const load = vi.fn().mockResolvedValue({ state: 'run', run });
    const { dialog } = await open(load, '01/12/2026, 00:30 UTC');

    expect(load).toHaveBeenCalledWith({ kind: 'recipe_run', runId: '42' });
    await within(dialog).findByText('claude-sonnet-5-5');
    expect(fields(dialog)).toEqual({
      Receita: 'site-profile · versão 3',
      Modelo: 'claude-sonnet-5-5',
      Tokens: '1.200 de entrada · 300 de saída',
      Custo: 'US$ 0,0123',
      Duração: '4,2 s',
      Desfecho: 'Concluída',
      'Instrução extra': 'Tom leve.',
    });
    expect(dialog.textContent).not.toContain('segredo do perfil');
  });

  it('sem instrução extra, diz que não havia; falha com o motivo; custo nulo é desconhecido', async () => {
    const failed: Run = {
      ...run,
      inputs: { mode: 'generate', profile: {} },
      costUsd: null,
      outcome: { status: 'failed', reason: 'o provedor recusou o pedido' },
    };
    const load = vi.fn().mockResolvedValue({ state: 'run', run: failed });
    const { dialog } = await open(load, '01/12/2026, 00:30 UTC');

    await within(dialog).findByText('claude-sonnet-5-5');
    const values = fields(dialog);
    expect(values['Instrução extra']).toBe('Nenhuma instrução extra valia nesta geração.');
    expect(values.Desfecho).toBe('Falhouo provedor recusou o pedido');
    expect(values.Custo).toBe('custo desconhecido');
  });

  it('execução pelo OpenRouter: o provedor e o modelo aparecem inteiros, com barra e variante (platform#1257)', async () => {
    const model = 'openrouter:fornecedor/modelo-x.1:variante';
    const load = vi.fn().mockResolvedValue({ state: 'run', run: { ...run, model, costUsd: null } });
    const { dialog } = await open(load, '01/12/2026, 00:30 UTC');

    await within(dialog).findByText(model);
    const values = fields(dialog);
    expect(values.Modelo).toBe(model);
    // Sem preço cadastrado para o modelo: desconhecido, não zero.
    expect(values.Custo).toBe('custo desconhecido');
  });

  it('artigo: estado, instrução extra do pedido, total e as etapas com o custo de cada uma', async () => {
    const load = vi.fn().mockResolvedValue({ state: 'article', production });
    const { dialog } = await open(load, '02/12/2026, 10:00 UTC');

    expect(load).toHaveBeenCalledWith({
      kind: 'article_production',
      productionId: 'p2',
      contentId: 7,
    });
    const stages = await within(dialog).findByRole('list', { name: 'Etapas' });
    expect(
      within(stages)
        .getAllByRole('listitem')
        .map((item) => plain(item.textContent)),
    ).toEqual(['draft1 tentativaUS$ 0,03', 'review2 tentativasUS$ 0,02 + custo desconhecido']);
    const values = fields(dialog);
    expect(values['Instrução extra']).toBe('Cite as fontes.');
    expect(values.Total).toBe('US$ 0,05 + custo desconhecido');
    expect(values.Estado).toBe('Concluída');
  });

  it('artigo sem conteúdo entregue: estado, motivo e custo já gasto, com o aviso, sem chamar o motor', async () => {
    const load = vi.fn();
    const { dialog } = await open(load, '03/12/2026, 10:00 UTC');

    expect(load).not.toHaveBeenCalled();
    expect(fields(dialog)).toEqual({
      Estado: 'Interrompidateto de custo atingido',
      'Custo já gasto': 'US$ 0,25',
    });
    expect(dialog.textContent).toContain(
      'O detalhe por etapa só fica disponível depois que o artigo é entregue para revisão.',
    );
  });

  it('geração de outro site: não encontrada', async () => {
    const load = vi.fn().mockResolvedValue({ state: 'not_found' });
    const { dialog } = await open(load, '01/12/2026, 00:30 UTC');

    await within(dialog).findByText('Esta geração não foi encontrada neste site.');
    expect(within(dialog).queryAllByRole('term')).toHaveLength(0);
  });

  it.each([
    ['indisponível', () => Promise.resolve({ state: 'unavailable' } as GenerationDetail)],
    ['sem sessão', () => Promise.resolve(null)],
    ['a ação falhou', () => Promise.reject(new Error('rede'))],
  ])('motor %s: aviso, fecha e o foco volta ao botão da linha', async (_, load) => {
    const { button, dialog } = await open(load, '01/12/2026, 00:30 UTC');

    await within(dialog).findByText(/Detalhe indisponível/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});
