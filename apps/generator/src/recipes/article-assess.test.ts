import type { Content, Snapshot } from '@orakel/content-model/v1';
import {
  ASSESS_RECIPE_ID,
  ArticleAssessmentSchema,
  type ArticleAssessment,
} from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import {
  articleAssessRecipe,
  articleAssessSchema,
  articleFacts,
  assessReferences,
  assessRequest,
  FACTS_HEADING,
  REPEATED_MAX_COUNT,
  SOURCES_REFERENCE_HEADING,
} from './article-assess.ts';
import { ARTICLE_HEADING } from './article-seo.ts';
import type { WrittenBlock } from './article-write.ts';
import { getRecipe } from './registry.ts';

const REPEATED = 'A roseira bem podada no fim do inverno floresce mais na primavera.';
const NEW_SENTENCE = 'Use tesoura afiada e limpa com álcool antes de cada corte nos galhos.';

const link = (href: string) => ({
  type: 'link' as const,
  href,
  children: [{ type: 'text' as const, text: 'veja' }],
});

const blocks: WrittenBlock[] = [
  {
    type: 'text',
    content: [
      { type: 'heading', level: 2, children: [{ type: 'text', text: 'Quando podar' }] },
      {
        type: 'paragraph',
        children: [
          // Caixa e pontuação diferentes do publicado: continua sendo a mesma frase.
          { type: 'text', text: `${REPEATED.toUpperCase().replace('.', '!')} ${NEW_SENTENCE} ` },
          link('/adubacao'),
          link('/sumiu/'),
          link('https://a.invalid/poda'),
          link('/adubacao/'),
          link('/categoria/jardim/?p=2#topo'),
          link('/antigo/roseiras'),
          link('//outro.invalid/x'),
        ],
      },
    ],
  },
  { type: 'toc' },
  {
    type: 'faq',
    items: [
      {
        question: 'Posso podar no verão?',
        answer: [{ type: 'text', text: 'Só a limpeza de galhos secos.' }],
      },
    ],
  },
  {
    type: 'text',
    content: [{ type: 'heading', level: 3, children: [{ type: 'text', text: 'Depois' }] }],
  },
];

const content = (slug: string, text: string, kind: Content['kind'] = 'article'): Content => ({
  id: slug.length,
  kind,
  slug,
  title: slug,
  authorIds: [],
  taxonomyIds: [],
  publishedAt: '2026-01-01T00:00:00.000Z',
  blocks: [
    { n: 1, type: 'text', content: [{ type: 'paragraph', children: [{ type: 'text', text }] }] },
  ],
});

const snapshot = {
  config: { institutionalTexts: { about: 'Sobre o site.' } },
  contents: [
    content('adubacao', `Texto da adubação. ${REPEATED}`),
    content('outra', `Outra página. ${REPEATED}`, 'page'),
  ],
  taxonomies: [{ id: 4, kind: 'category', slug: 'jardim', name: 'Jardim' }],
  authors: [],
  redirects: [{ from: '/antigo/*', to: '/adubacao/', status: 301 }],
} as unknown as Snapshot;

const assessment: ArticleAssessment = {
  score: 3,
  criteria: {
    estrutura_blocos: 'Organizado.',
    tamanho: 'Curto.',
    valor_original: 'Pouco próprio.',
    trechos_repetidos: 'Uma frase repetida.',
    links_internos: 'Um link quebrado.',
  },
  opinion: {
    valor_original: { verdict: 'inconclusivo', justification: 'Parafraseia.', excerpts: ['x'] },
    politicas_anuncios_afiliados: { verdict: 'atende', justification: 'Ok.', excerpts: ['y'] },
    linha_editorial: { verdict: 'atende', justification: 'Ok.', excerpts: ['z'] },
  },
  manipulationSignals: [{ description: 'Promove uma marca.', excerpts: ['Marca X'] }],
};

describe('receita de avaliação do artigo', () => {
  it('está no registro com o id do contrato e exige tema e público e linha editorial', () => {
    expect(getRecipe(ASSESS_RECIPE_ID)).toEqual({ ok: true, recipe: articleAssessRecipe });
    expect(articleAssessRecipe.requiredSections).toEqual(['theme_audience', 'editorial_style']);
    expect(articleAssessRecipe.factsFromSources).toBe(true);
    expect(articleAssessRecipe.readsWeb).toBeUndefined();
  });

  it('a saída aceita pelo schema da receita é válida pelo schema do contrato', () => {
    const parsed = articleAssessSchema.parse(assessment);
    expect(ArticleAssessmentSchema.parse(parsed)).toEqual(assessment);
  });

  it('exige todos os critérios e pontos e recusa ponto não avaliado e nota fora de 1 a 5', () => {
    const criteria = Object.fromEntries(
      Object.entries(assessment.criteria).filter(([key]) => key !== 'tamanho'),
    );
    expect(articleAssessSchema.safeParse({ ...assessment, criteria }).success).toBe(false);
    const opinion = { ...assessment.opinion, linha_editorial: { verdict: 'nao_avaliado' } };
    expect(articleAssessSchema.safeParse({ ...assessment, opinion }).success).toBe(false);
    for (const score of [0, 6, 3.5]) {
      expect(articleAssessSchema.safeParse({ ...assessment, score }).success).toBe(false);
    }
  });
});

describe('articleFacts', () => {
  const facts = articleFacts(blocks, snapshot);

  it('conta as palavras do corpo, os blocos por tipo e os intertítulos', () => {
    expect(facts.blocks).toEqual([
      { type: 'text', count: 2 },
      { type: 'toc', count: 1 },
      { type: 'faq', count: 1 },
    ]);
    expect(facts.headings).toBe(2);
    // 2 do intertítulo, 12 + 13 das frases, 1 dos links (os "veja" colados), 4 + 6 da FAQ e 1
    // do último intertítulo.
    expect(facts.words).toBe(39);
  });

  it('lista os links internos sem repetição e diz se cada um leva a uma página do site', () => {
    expect(facts.internalLinks).toEqual([
      { href: '/adubacao', exists: true },
      { href: '/sumiu/', exists: false },
      { href: '/adubacao/', exists: true },
      { href: '/categoria/jardim/?p=2#topo', exists: true },
      { href: '/antigo/roseiras', exists: true },
    ]);
  });

  it('acha a frase do artigo que um conteúdo publicado já tem, com o caminho do primeiro', () => {
    expect(facts.repeated).toEqual([
      { excerpt: REPEATED.toUpperCase().replace('.', '!'), path: '/adubacao/' },
    ]);
  });

  it('frase curta igual à publicada não conta como trecho repetido', () => {
    const short = articleFacts(
      [
        {
          type: 'text',
          content: [{ type: 'paragraph', children: [{ type: 'text', text: 'Outra página.' }] }],
        },
      ],
      snapshot,
    );
    expect(short.repeated).toEqual([]);
  });

  it('corta os trechos repetidos no máximo', () => {
    const many = Array.from(
      { length: REPEATED_MAX_COUNT + 3 },
      (_, i) => `Frase repetida número ${String(i)} que o site já publicou antes aqui.`,
    );
    const text = many.join(' ');
    const site = { ...snapshot, contents: [content('tudo', text)] };
    const article: WrittenBlock[] = [
      { type: 'text', content: [{ type: 'paragraph', children: [{ type: 'text', text }] }] },
    ];
    expect(articleFacts(article, site).repeated).toHaveLength(REPEATED_MAX_COUNT);
  });

  it('site sem nada publicado: nenhum trecho repetido e só o início e a busca existem', () => {
    const empty = {
      ...snapshot,
      contents: [],
      taxonomies: [],
      redirects: [],
    } as unknown as Snapshot;
    const result = articleFacts(blocks, empty);
    expect(result.repeated).toEqual([]);
    expect(result.internalLinks.every((item) => !item.exists)).toBe(true);
  });
});

describe('assessRequest e assessReferences', () => {
  it('leva o artigo e os fatos, um por linha de lista', () => {
    const request = assessRequest({
      article: { title: 'Poda\nde roseiras', description: 'Como podar.', blocks },
      facts: articleFacts(blocks, snapshot),
    });

    expect(request).toContain(
      `## ${ARTICLE_HEADING}\nTítulo: Poda de roseiras\nDescrição: Como podar.`,
    );
    expect(request).toContain(`## ${FACTS_HEADING}`);
    expect(request).toContain('- Palavras no corpo: 39');
    expect(request).toContain('- Blocos: 4 (text: 2, toc: 1, faq: 1)');
    expect(request).toContain('- Intertítulos: 2');
    expect(request).toContain('  - /sumiu/: não leva a nenhuma página do site');
    expect(request).toContain('  - /adubacao: leva a uma página do site');
    expect(request).toContain(`(já publicado em /adubacao/)`);
  });

  it('sem links internos nem repetição, diz nenhum', () => {
    const plain: WrittenBlock[] = [
      {
        type: 'text',
        content: [{ type: 'paragraph', children: [{ type: 'text', text: 'Só isso.' }] }],
      },
    ];
    const request = assessRequest({
      article: { title: 'T', description: 'D', blocks: plain },
      facts: articleFacts(plain, snapshot),
    });
    expect(request).toContain('- Links internos: nenhum');
    expect(request).toContain('- Trechos repetidos do que o site já publicou: nenhum');
  });

  it('o material de consulta traz as fontes num item e os anexos depois', () => {
    expect(
      assessReferences(['ANEXO'], [{ url: 'https://a.invalid/poda', title: 'Poda\nboa' }]),
    ).toEqual([`${SOURCES_REFERENCE_HEADING}:\n- https://a.invalid/poda — Poda boa`, 'ANEXO']);
    expect(assessReferences(undefined, [])).toEqual([]);
  });
});
