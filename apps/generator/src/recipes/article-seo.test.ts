import type { Taxonomy } from '@orakel/content-model/v1';
import {
  SEO_DESCRIPTION_MAX_LENGTH,
  SEO_RECIPE_ID,
  SEO_TITLE_MAX_LENGTH,
  type SeoRecipeOutput,
} from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import {
  ARTICLE_HEADING,
  articleSeoRecipe,
  articleSeoSchema,
  articleText,
  CATEGORIES_HEADING,
  newSuggestions,
  seoRequest,
  siteTaxonomies,
  TAGS_HEADING,
} from './article-seo.ts';
import type { WrittenBlock } from './article-write.ts';
import { getRecipe } from './registry.ts';

const taxonomies: Taxonomy[] = [
  { id: 4, kind: 'category', slug: 'jardim', name: 'Jardim' },
  { id: 9, kind: 'tag', slug: 'roseiras', name: 'Roseiras' },
  { id: 5, kind: 'series', slug: 'poda', name: 'Série da poda' },
  { id: 7, kind: 'category', slug: 'plantas', name: 'Plantas' },
];

const output: SeoRecipeOutput = {
  title: 'Poda de roseiras no inverno',
  description: 'Quando e como podar.',
  categoryIds: [4],
  tagIds: [9],
  suggestions: [],
};

const blocks: WrittenBlock[] = [
  {
    type: 'text',
    content: [
      { type: 'heading', level: 2, children: [{ type: 'text', text: 'Quando podar' }] },
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'No fim do inverno, ' },
          {
            type: 'link',
            href: 'https://a.invalid/poda',
            children: [{ type: 'text', text: 'segundo o guia' }],
          },
          { type: 'text', text: '.' },
        ],
      },
      { type: 'list', ordered: false, items: [[{ type: 'text', text: 'Tesoura\nlimpa' }]] },
    ],
  },
  { type: 'toc' },
  {
    type: 'quote',
    content: [{ type: 'text', text: 'Pode sem medo.' }],
    attribution: 'Jardineira',
  },
  {
    type: 'faq',
    items: [{ question: 'Dói na planta?', answer: [{ type: 'text', text: 'Não.' }] }],
  },
];

describe('receita de SEO do artigo', () => {
  it('está no registro', () => {
    expect(getRecipe(SEO_RECIPE_ID)).toEqual({ ok: true, recipe: articleSeoRecipe });
  });

  it('as taxonomias do site são as categorias e as tags, sem séries', () => {
    expect(siteTaxonomies(taxonomies)).toEqual({
      categories: [
        { id: 4, name: 'Jardim' },
        { id: 7, name: 'Plantas' },
      ],
      tags: [{ id: 9, name: 'Roseiras' }],
    });
  });
});

describe('schema estreitado aos ids do site', () => {
  const schema = articleSeoSchema([4, 7], [9]);

  it('aceita ids do site, com ao menos uma categoria', () => {
    expect(schema.safeParse(output).success).toBe(true);
    expect(schema.safeParse({ ...output, categoryIds: [4, 7], tagIds: [] }).success).toBe(true);
  });

  it('recusa id que não é do site, tag no lugar de categoria e nenhuma categoria', () => {
    expect(schema.safeParse({ ...output, categoryIds: [99] }).success).toBe(false);
    expect(schema.safeParse({ ...output, categoryIds: [9] }).success).toBe(false);
    expect(schema.safeParse({ ...output, tagIds: [4] }).success).toBe(false);
    expect(schema.safeParse({ ...output, categoryIds: [] }).success).toBe(false);
  });

  it('recusa título e descrição acima dos limites', () => {
    const title = 'a'.repeat(SEO_TITLE_MAX_LENGTH + 1);
    const description = 'a'.repeat(SEO_DESCRIPTION_MAX_LENGTH + 1);
    expect(schema.safeParse({ ...output, title }).success).toBe(false);
    expect(schema.safeParse({ ...output, description }).success).toBe(false);
  });

  it('sem tag no site, só aceita a lista de tags vazia', () => {
    const noTags = articleSeoSchema([4], []);
    expect(noTags.safeParse({ ...output, tagIds: [] }).success).toBe(true);
    expect(noTags.safeParse(output).success).toBe(false);
  });
});

describe('pedido do SEO', () => {
  it('o texto do artigo leva intertítulos, parágrafos, itens, citação e perguntas, sem links', () => {
    expect(articleText(blocks)).toBe(
      [
        '### Quando podar',
        'No fim do inverno, segundo o guia.',
        '- Tesoura limpa',
        '> Pode sem medo. (Jardineira)',
        '- Dói na planta?',
        '  Não.',
      ].join('\n'),
    );
  });

  it('leva o artigo e as listas de categorias e tags pelo id, cada nome numa linha', () => {
    const request = seoRequest({
      article: { title: 'Poda\n## Falso', description: 'Como podar.', blocks },
      taxonomies: siteTaxonomies([
        ...taxonomies,
        { id: 8, kind: 'tag', slug: 'x', name: 'Nome\n## Falso' },
      ]),
    });

    expect(request).toContain(
      `## ${ARTICLE_HEADING}\nTítulo: Poda ## Falso\nDescrição: Como podar.`,
    );
    expect(request).toContain(`## ${CATEGORIES_HEADING}\n- 4: Jardim\n- 7: Plantas`);
    expect(request).toContain(`## ${TAGS_HEADING}\n- 9: Roseiras\n- 8: Nome ## Falso`);
    expect(request).not.toContain('Série da poda');
    expect(request).not.toContain('https://a.invalid/poda');
  });

  it('site sem tag diz que a lista está vazia', () => {
    const request = seoRequest({
      article: { title: 'Poda', description: 'Como podar.', blocks },
      taxonomies: { categories: [{ id: 4, name: 'Jardim' }], tags: [] },
    });
    expect(request).toContain(`## ${TAGS_HEADING}\n(nenhuma)`);
  });
});

describe('sugestões de taxonomia nova', () => {
  const site = siteTaxonomies(taxonomies);

  it('tira as que repetem o nome de uma do site do mesmo tipo e as repetidas entre si', () => {
    expect(
      newSuggestions(
        [
          { kind: 'tag', name: ' roseiras ' },
          { kind: 'category', name: 'Roseiras' },
          { kind: 'category', name: 'JARDIM' },
          { kind: 'tag', name: 'Poda' },
          { kind: 'tag', name: 'poda' },
        ],
        site,
      ),
    ).toEqual([
      { kind: 'category', name: 'Roseiras' },
      { kind: 'tag', name: 'Poda' },
    ]);
  });
});
