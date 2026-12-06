// Receita de SEO e taxonomias do artigo (workspace#171, R4; platform#1174): a terceira etapa do
// pipeline `article`. Com o artigo escrito e as categorias e tags do site (no bloco do pedido),
// devolve o título e a descrição para buscadores, as taxonomias existentes que servem, pelo id, e,
// à parte, nomes de categorias ou tags novas, que só viram taxonomia se quem revisa aceitar.
//
// O schema base (limites de 60 e 160 caracteres) fica no contrato; a etapa o estreita aos ids do
// site, como lista fechada (enum), no molde do enum de categorias da geração antiga do
// Backoffice: id inventado é saída inválida, sem chegar ao resultado.
import type { Inline, RichText, Taxonomy } from '@orakel/content-model/v1';
import {
  SEO_DESCRIPTION_MAX_LENGTH,
  SEO_RECIPE_ID,
  SEO_TITLE_MAX_LENGTH,
  SeoRecipeOutputSchema,
  type SeoRecipeOutput,
  type TaxonomySuggestion,
} from '@orakel/generator-contract';
import { z } from 'zod';
import { oneLine, type WrittenBlock } from './article-write.ts';
import { REQUEST_LABEL } from './prompt.ts';
import type { Recipe } from './recipe.ts';

export const ARTICLE_HEADING = 'Artigo escrito';
export const CATEGORIES_HEADING = 'Categorias do site';
export const TAGS_HEADING = 'Tags do site';

/** Categoria ou tag do site, como o modelo a vê: o id e o nome. */
export type SiteTaxonomy = { readonly id: number; readonly name: string };

export type SiteTaxonomies = {
  readonly categories: readonly SiteTaxonomy[];
  readonly tags: readonly SiteTaxonomy[];
};

/** As categorias e tags do snapshot, na ordem dele; séries ficam fora. */
export function siteTaxonomies(taxonomies: readonly Taxonomy[]): SiteTaxonomies {
  const of = (kind: Taxonomy['kind']) =>
    taxonomies.filter((taxonomy) => taxonomy.kind === kind).map(({ id, name }) => ({ id, name }));
  return { categories: of('category'), tags: of('tag') };
}

/**
 * O schema da saída com os ids restritos aos do site: ao menos uma categoria da lista e só tags
 * da lista (nenhuma, quando o site não tem tag).
 */
export function articleSeoSchema(
  categoryIds: readonly [number, ...number[]],
  tagIds: readonly number[],
): z.ZodType<SeoRecipeOutput> {
  const [firstTag, ...otherTags] = tagIds;
  return SeoRecipeOutputSchema.extend({
    categoryIds: z.array(z.literal(categoryIds)).min(1),
    tagIds:
      firstTag === undefined
        ? z.array(z.number().int().positive()).max(0)
        : z.array(z.literal([firstTag, ...otherTags])),
  });
}

function inlineText(inlines: readonly Inline[]): string {
  return inlines
    .map((inline) =>
      inline.type === 'link' ? inline.children.map((child) => child.text).join('') : inline.text,
    )
    .join('');
}

function richTextLines(content: RichText): string[] {
  return content.flatMap((node) => {
    switch (node.type) {
      case 'heading':
        return [`${'#'.repeat(node.level + 1)} ${oneLine(inlineText(node.children))}`];
      case 'paragraph':
        return [oneLine(inlineText(node.children))];
      case 'list':
        return node.items.map((item) => `- ${oneLine(inlineText(item))}`);
    }
  });
}

/**
 * O texto do corpo, sem links nem marcas: intertítulos abaixo do nível do bloco do artigo, uma
 * linha por parágrafo, item, citação, pergunta e resposta. O sumário não tem texto próprio.
 */
export function articleText(blocks: readonly WrittenBlock[]): string {
  return blocks
    .flatMap((block) => {
      switch (block.type) {
        case 'text':
          return richTextLines(block.content);
        case 'quote':
          return [
            `> ${oneLine(inlineText(block.content))}${
              block.attribution === undefined ? '' : ` (${oneLine(block.attribution)})`
            }`,
          ];
        case 'faq':
          return block.items.flatMap((item) => [
            `- ${oneLine(item.question)}`,
            `  ${oneLine(inlineText(item.answer))}`,
          ]);
        case 'toc':
          return [];
      }
    })
    .join('\n');
}

export type SeoRequestInputs = {
  article: { title: string; description: string; blocks: readonly WrittenBlock[] };
  taxonomies: SiteTaxonomies;
};

function taxonomyLines(list: readonly SiteTaxonomy[]): string {
  return list.length === 0
    ? '(nenhuma)'
    : list.map(({ id, name }) => `- ${String(id)}: ${oneLine(name)}`).join('\n');
}

/**
 * O pedido livre do SEO: o artigo escrito e as listas de categorias e tags (id: nome). Cada nome
 * fica numa linha de lista, para o texto não abrir um bloco falso no pedido.
 */
export function seoRequest({ article, taxonomies }: SeoRequestInputs): string {
  return [
    `## ${ARTICLE_HEADING}\nTítulo: ${oneLine(article.title)}\nDescrição: ${oneLine(article.description)}\n\n${articleText(article.blocks)}`,
    `## ${CATEGORIES_HEADING}\n${taxonomyLines(taxonomies.categories)}`,
    `## ${TAGS_HEADING}\n${taxonomyLines(taxonomies.tags)}`,
  ].join('\n\n');
}

/** Nome comparável: sem espaços nas pontas nem repetidos, sem diferença de caixa. */
function comparable(name: string): string {
  return oneLine(name).normalize('NFC').toLocaleLowerCase('pt-BR');
}

/**
 * As sugestões que são de fato novas: sem as que repetem o nome de uma taxonomia do site do mesmo
 * tipo e sem repetição entre si, na ordem da saída.
 */
export function newSuggestions(
  suggestions: readonly TaxonomySuggestion[],
  taxonomies: SiteTaxonomies,
): TaxonomySuggestion[] {
  const existing = {
    category: new Set(taxonomies.categories.map(({ name }) => comparable(name))),
    tag: new Set(taxonomies.tags.map(({ name }) => comparable(name))),
  };
  const seen = new Set<string>();
  return suggestions.filter(({ kind, name }) => {
    const key = `${kind}:${comparable(name)}`;
    if (existing[kind].has(comparable(name)) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const articleSeoRecipe: Recipe<SeoRecipeOutput> = {
  id: SEO_RECIPE_ID,
  version: 1,
  requiredSections: ['theme_audience', 'editorial_style'],
  outputSchema: SeoRecipeOutputSchema,
  instructions: [
    `Prepare o artigo de "${ARTICLE_HEADING}", em "${REQUEST_LABEL}", para buscadores e para a organização do site.`,
    `\`title\` é o título para buscadores, com no máximo ${String(SEO_TITLE_MAX_LENGTH)} caracteres: diga o assunto do artigo com as palavras que o público do perfil buscaria.`,
    `\`description\` é a descrição para buscadores, com no máximo ${String(SEO_DESCRIPTION_MAX_LENGTH)} caracteres: resuma o que o leitor encontra no artigo, sem repetir o título.`,
    `\`categoryIds\`: os ids de uma ou mais categorias de "${CATEGORIES_HEADING}" que descrevem o artigo; ao menos uma, só ids da lista.`,
    `\`tagIds\`: os ids das tags de "${TAGS_HEADING}" que servem ao artigo; nenhuma, se nenhuma servir; só ids da lista.`,
    '`suggestions`: só quando faltar no site uma categoria ou tag que descreva bem o artigo, o nome dela (`name`) e se é categoria ou tag (`kind`); nunca repita uma que já está nas listas. Pode ficar vazio.',
    'Siga o tema e o público e a linha editorial do perfil. Escreva em português do Brasil.',
  ].join('\n'),
};
