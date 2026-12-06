import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ContentEditor } from '@/components/contents/ContentEditor';
import { ReviewCost } from '@/components/review/ReviewCost';
import { ReviewOpinion } from '@/components/review/ReviewOpinion';
import { ReviewPanel } from '@/components/review/ReviewPanel';
import { ReviewSources } from '@/components/review/ReviewSources';
import { ReviewSuggestions } from '@/components/review/ReviewSuggestions';
import ButtonLink from '@/components/ui/Button/ButtonLink';
import type { Role } from '@/db/schema/index.ts';

// Tela de revisão (#767): com `content.amend` e a versão em revisão, o passo Ajustes recebe o
// editor no modo `amend`, ligado à versão vista e voltando à revisão em `?passo=ajustes`; a
// versão não aparece embutida (#880). Sem a permissão, ou fora de revisão, nada de editor (nem as opções
// dele são lidas), e o "Corrigir" da rota provisória (#751) não existe mais. O parecer automático
// da versão vista (workspace#94) vai ao painel com os rótulos dos três pontos. O custo do artigo
// (#1125) e as fontes (#1177) vão a blocos próprios, e o motor fora do ar não tira o painel da tela. A avaliação do
// motor da versão vista (workspace#172) vai ao mesmo cartão, sem entrar no bloqueio. As
// sugestões de taxonomia (#1178) vão ao bloco próprio, sem as já aplicadas, e o aceite só com
// `content.amend` e a versão em revisão.

const state = vi.hoisted(() => ({
  roles: ['revisor'] as Role[],
  status: 'em_revisao',
}));
const options = vi.hoisted(() => ({
  read: vi.fn(() =>
    Promise.resolve({ blockTypes: ['text'], media: {}, authors: [], taxonomies: [] }),
  ),
}));

const opinion = vi.hoisted(() => ({
  read: vi.fn(() => Promise.resolve({ ok: true, value: { state: 'pendente' } })),
}));

const assessment = vi.hoisted(() => ({
  read: vi.fn(() => Promise.resolve<{ ok: true; value: unknown }>({ ok: true, value: null })),
}));

const cost = vi.hoisted(() => ({
  read: vi.fn(() => Promise.resolve<{ state: string }>({ state: 'unavailable' })),
}));

const research = vi.hoisted(() => ({
  read: vi.fn(() =>
    Promise.resolve<{ state: string; research?: unknown }>({ state: 'unavailable' }),
  ),
}));
const taxonomies = vi.hoisted(() => ({ list: vi.fn() }));

const data = { kind: 'article', slug: 'guia', title: 'Guia', blocks: [], taxonomyIds: [1] };

vi.mock('../../editorial-page.tsx', () => ({
  sitePageContext: () =>
    Promise.resolve({
      ok: true,
      value: {
        actor: { email: 'r@x', roles: state.roles },
        db: {},
        site: { id: 'exemplo-a', name: 'Exemplo A', timeZone: 'UTC' },
      },
    }),
}));
vi.mock('../../conteudos/content-versions.ts', () => ({
  readContentVersions: () =>
    Promise.resolve({
      actor: { email: 'r@x', roles: state.roles },
      timeZone: 'America/Sao_Paulo',
      site: { id: 'exemplo-a', name: 'Exemplo A', domain: '' },
      versions: { ok: true, value: [{ version: 2, status: state.status, data }] },
    }),
}));
vi.mock('../../conteudos/content-urls.ts', () => ({
  previewUrl: (siteId: string, value: { slug: string }) => `/previa/${siteId}/${value.slug}`,
}));
vi.mock('../../conteudos/editor-options.ts', () => ({ editorOptions: options.read }));
vi.mock('@/domain/reviews/reviews.ts', () => ({
  REVIEW_CHECKLIST: [],
  reviewChecks: () => Promise.resolve({ ok: true, value: { checks: [] } }),
  // Primeira revisão (sem base): "O que mudou" (#768) fica de fora.
  reviewChanges: () => Promise.resolve({ ok: true, value: null }),
}));
vi.mock('@/domain/reviews/link-checks.ts', () => ({
  linkCheckFor: () => Promise.resolve({ ok: true, value: undefined }),
}));
vi.mock('@/domain/reviews/opinions.ts', () => ({
  opinionFor: opinion.read,
}));
vi.mock('@/domain/reviews/assessments.ts', () => ({ assessmentFor: assessment.read }));
vi.mock('@/domain/reviews/confirmations.ts', () => ({
  reviewConfirmations: () => Promise.resolve({ ok: true, value: [] }),
}));
vi.mock('@/components/review/reviewCheckItems.ts', () => ({
  reviewCheckItems: () => [],
  hasError: () => false,
}));
vi.mock('./article-cost.ts', () => ({ readArticleCost: cost.read }));
vi.mock('./content-research.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readContentResearch: research.read,
}));
vi.mock('@/domain/content/taxonomies.ts', () => ({
  listTaxonomies: taxonomies.list,
  sameTaxonomyName: (a: string, b: string) => a.toLowerCase() === b.toLowerCase(),
}));
vi.mock('../actions.ts', () => ({
  acceptSuggestionAction: { bind: (...args: unknown[]) => ({ bound: args.slice(1) }) },
  amendAction: vi.fn(),
  approveAction: vi.fn(),
  approvePublishAction: vi.fn(),
  approveScheduleAction: vi.fn(),
  confirmAction: vi.fn(),
  confirmAllAction: vi.fn(),
  returnAction: vi.fn(),
}));

const { default: ReviewPage } = await import('./page.tsx');

/** Elementos do tipo pedido na árvore devolvida pela página, na ordem. */
function findAll(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return (node as ReactNode[]).flatMap((child) => findAll(child, type));
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  const props = node.props;
  const nested = Object.values(props).flatMap((value) =>
    isValidElement(value) || Array.isArray(value) ? findAll(value as ReactNode, type) : [],
  );
  return node.type === type ? [node, ...nested] : nested;
}

const render = () =>
  ReviewPage({
    params: Promise.resolve({ site: 'exemplo-a', id: '7' }),
    searchParams: Promise.resolve({ passo: 'ajustes' }),
  });

describe('tela de revisão, passo Ajustes (#767)', () => {
  beforeEach(() => {
    state.roles = ['revisor'];
    state.status = 'em_revisao';
    options.read.mockClear();
  });

  it('com content.amend e a versão em revisão, o painel recebe o editor de correção', async () => {
    const page = await render();
    const panel = findAll(page, ReviewPanel)[0]!;
    expect(panel.props.step).toBe('ajustes');
    expect(panel.props.canAmend).toBe(true);
    const editor = findAll(panel.props.amend as ReactNode, ContentEditor)[0]!;
    expect(editor.props).toMatchObject({
      mode: 'amend',
      siteId: 'exemplo-a',
      backHref: '/sites/exemplo-a/revisao/7?passo=ajustes',
      timeZone: 'America/Sao_Paulo',
      defaultValues: data,
      previewUrl: '/previa/exemplo-a/guia',
    });
    // Sem visualização embutida (#880): a prévia só abre pelo cabeçalho, em nova aba.
    expect(findAll(page, 'iframe')).toHaveLength(0);
  });

  it('sem content.amend, nem editor nem leitura das opções', async () => {
    state.roles = ['editor'];
    const page = await render();
    const panel = findAll(page, ReviewPanel)[0]!;
    expect(panel.props.canAmend).toBe(false);
    expect(panel.props.amend).toBeFalsy();
    expect(options.read).not.toHaveBeenCalled();
  });

  it('com a versão fora de revisão, nem editor nem leitura das opções', async () => {
    state.status = 'aprovado';
    const page = await render();
    expect(findAll(page, ReviewPanel)[0]!.props.amend).toBeFalsy();
    expect(options.read).not.toHaveBeenCalled();
  });

  it('o "Corrigir" da rota provisória não existe mais', async () => {
    const page = await render();
    expect(findAll(page, ButtonLink)).toHaveLength(0);
  });
});

describe('tela de revisão, parecer automático (workspace#94)', () => {
  it('lê o parecer da versão vista e o passa ao painel, com os rótulos dos pontos', async () => {
    const page = await render();
    expect(opinion.read).toHaveBeenCalledWith({}, expect.anything(), {
      siteId: 'exemplo-a',
      contentId: 7,
      version: 2,
    });
    const panel = findAll(page, ReviewPanel)[0]!;
    const section = findAll(panel.props.opinion as ReactNode, ReviewOpinion)[0]!;
    expect(section.props.state).toEqual({ state: 'pendente' });
    expect((section.props.points as { key: string }[]).map((point) => point.key)).toEqual([
      'valor_original',
      'politicas_anuncios_afiliados',
      'linha_editorial',
    ]);
    // Só informa: não entra no bloqueio das aprovações.
    expect(panel.props.blocked).toBe(false);
  });
});

describe('tela de revisão, avaliação automática (workspace#172)', () => {
  it('lê a avaliação da versão vista e a passa ao cartão, sem bloquear a aprovação', async () => {
    const stored = { assessment: { score: 1 }, copiedFromVersion: 1 };
    assessment.read.mockResolvedValueOnce({ ok: true, value: stored });
    const page = await render();
    expect(assessment.read).toHaveBeenCalledWith({}, expect.anything(), {
      siteId: 'exemplo-a',
      contentId: 7,
      version: 2,
    });
    const panel = findAll(page, ReviewPanel)[0]!;
    const section = findAll(panel.props.opinion as ReactNode, ReviewOpinion)[0]!;
    expect(section.props.assessment).toBe(stored);
    // Nota 1 só informa: aprovar continua disponível.
    expect(panel.props.blocked).toBe(false);
    expect(panel.props.canApprove).toBe(true);
  });

  it('sem avaliação, o cartão recebe só o parecer antigo', async () => {
    const page = await render();
    const panel = findAll(page, ReviewPanel)[0]!;
    const section = findAll(panel.props.opinion as ReactNode, ReviewOpinion)[0]!;
    expect(section.props.assessment).toBeNull();
    expect(section.props.state).toEqual({ state: 'pendente' });
  });
});

describe('tela de revisão, custo do artigo (#1125)', () => {
  it('lê o custo do conteúdo e o passa ao bloco, com o fuso do site', async () => {
    const value = { state: 'cost', cost: { productions: [] } };
    cost.read.mockResolvedValueOnce(value);
    const page = await render();
    expect(cost.read).toHaveBeenCalledWith('exemplo-a', 7);
    const block = findAll(page, ReviewCost)[0]!;
    expect(block.props).toEqual({ cost: value, timeZone: 'America/Sao_Paulo' });
  });

  it('com o custo indisponível, o bloco avisa e o painel da revisão continua na tela', async () => {
    const page = await render();
    expect(findAll(page, ReviewCost)[0]!.props.cost).toEqual({ state: 'unavailable' });
    expect(findAll(page, ReviewPanel)).toHaveLength(1);
  });
});

describe('tela de revisão, taxonomias sugeridas (#1178)', () => {
  const proposed = [
    { kind: 'category', name: 'guias' },
    { kind: 'tag', name: 'Café' },
  ];

  beforeEach(() => {
    state.roles = ['revisor'];
    state.status = 'em_revisao';
    taxonomies.list.mockReset();
    taxonomies.list.mockResolvedValue({
      ok: true,
      value: [
        { id: 1, kind: 'category', slug: 'guias', name: 'Guias' },
        { id: 2, kind: 'tag', slug: 'cafe', name: 'Café' },
      ],
    });
    research.read.mockResolvedValueOnce({
      state: 'research',
      research: { siteId: 'exemplo-a', contentId: 7, sources: [], suggestions: proposed },
    });
  });

  it('passa ao bloco só as não aplicadas à versão, com o aceite ligado à versão vista', async () => {
    const page = await render();
    expect(research.read).toHaveBeenCalledWith('exemplo-a', 7);
    const block = findAll(page, ReviewSuggestions)[0]!;
    // "guias" é a categoria 1, já aplicada; a tag "Café" existe no site, mas não no artigo.
    expect(block.props.suggestions).toEqual({
      state: 'suggestions',
      suggestions: [{ kind: 'tag', name: 'Café' }],
    });
    expect(block.props.accept).toEqual({ bound: ['exemplo-a', 7, 2] });
  });

  it('sem content.amend, o bloco lista sem aceite', async () => {
    state.roles = ['editor'];
    const page = await render();
    expect(findAll(page, ReviewSuggestions)[0]!.props.accept).toBeUndefined();
  });

  it('com a versão fora de revisão, o bloco lista sem aceite', async () => {
    state.status = 'aprovado';
    const page = await render();
    expect(findAll(page, ReviewSuggestions)[0]!.props.accept).toBeUndefined();
  });

  it('com o motor indisponível, o bloco avisa sem ler as taxonomias e o painel continua', async () => {
    research.read.mockReset();
    research.read.mockResolvedValue({ state: 'unavailable' });
    const page = await render();
    expect(findAll(page, ReviewSuggestions)[0]!.props.suggestions).toEqual({
      state: 'unavailable',
    });
    expect(taxonomies.list).not.toHaveBeenCalled();
    expect(findAll(page, ReviewPanel)).toHaveLength(1);
  });
});

describe('tela de revisão, fontes do artigo (#1177)', () => {
  it('passa ao bloco as fontes da mesma leitura das sugestões', async () => {
    const sources = [{ title: 'Guia', url: 'https://exemplo.com' }];
    research.read.mockResolvedValueOnce({
      state: 'research',
      research: { siteId: 'exemplo-a', contentId: 7, sources, suggestions: [] },
    });
    const page = await render();
    expect(research.read).toHaveBeenCalledWith('exemplo-a', 7);
    expect(findAll(page, ReviewSources)[0]!.props).toEqual({
      sources: { state: 'sources', sources },
    });
  });

  it('com o motor indisponível, o bloco avisa e o painel da revisão continua na tela', async () => {
    const page = await render();
    expect(findAll(page, ReviewSources)[0]!.props.sources).toEqual({ state: 'unavailable' });
    expect(findAll(page, ReviewPanel)).toHaveLength(1);
  });
});
