// Receita de escrita do artigo (workspace#171, R2 e R3; platform#1173): a segunda etapa do
// pipeline `article`. Com o roteiro e as fontes da pesquisa (no bloco do pedido), o perfil, os
// anexos (no material de consulta) e a instrução extra, devolve o título, a descrição e o corpo
// em blocos. Não lê a web: escreve a partir do que a pesquisa já leu, e usa como fato o que está
// no material (`factsFromSources`).
//
// A saída deriva dos schemas de bloco do @orakel/content-model/v1, sem o número do bloco (`n`),
// que a etapa atribui. O contrato não depende do modelo de conteúdo, por isso o schema fica aqui,
// no molde do `articleSchema` da geração antiga do Backoffice. O `outputSchema` da receita aceita
// todo tipo que o motor escreve; a etapa pede ao modelo o schema estreitado aos tipos do pedido.
import {
  FaqBlockSchema,
  QuoteBlockSchema,
  TextBlockSchema,
  TocBlockSchema,
  type Inline,
  type RichText,
} from '@orakel/content-model/v1';
import { WRITE_RECIPE_ID, type ResearchRecipeOutput } from '@orakel/generator-contract';
import { z } from 'zod';
import { REFERENCES_LABEL, REQUEST_LABEL } from './prompt.ts';
import type { Recipe } from './recipe.ts';

/** Tipos de bloco que o motor escreve; `image` fica fora (exige mídia, workspace#173). */
export const WRITTEN_BLOCKS = {
  text: TextBlockSchema.omit({ n: true }),
  toc: TocBlockSchema.omit({ n: true }),
  quote: QuoteBlockSchema.omit({ n: true }),
  faq: FaqBlockSchema.omit({ n: true }),
} as const;

export type WrittenBlockType = keyof typeof WRITTEN_BLOCKS;
export type WrittenBlock = z.infer<(typeof WRITTEN_BLOCKS)[WrittenBlockType]>;

export const WRITTEN_BLOCK_TYPES = Object.keys(WRITTEN_BLOCKS) as readonly WrittenBlockType[];

export type ArticleWriteOutput = {
  title: string;
  description: string;
  blocks: WrittenBlock[];
};

function isWrittenBlockType(type: string): type is WrittenBlockType {
  return Object.hasOwn(WRITTEN_BLOCKS, type);
}

/** Os tipos do pedido que o motor escreve, na ordem do pedido e sem repetição. */
export function writtenBlockTypes(blockTypes: readonly string[] | undefined): WrittenBlockType[] {
  return [...new Set((blockTypes ?? []).filter(isWrittenBlockType))];
}

/** O schema da saída com o corpo restrito aos tipos dados (ao menos um). */
export function articleWriteSchema(
  types: readonly [WrittenBlockType, ...WrittenBlockType[]],
): z.ZodType<ArticleWriteOutput> {
  const [first, ...rest] = types.map((type) => WRITTEN_BLOCKS[type]);
  return z.object({
    title: z.string().trim().min(1),
    description: z.string().trim().min(1),
    blocks: z.array(z.discriminatedUnion('type', [first!, ...rest])).min(1),
  });
}

export const ArticleWriteOutputSchema = articleWriteSchema(['text', 'toc', 'quote', 'faq']);

export const OUTLINE_HEADING = 'Roteiro da pesquisa';
export const SOURCES_HEADING = 'Fontes da pesquisa';
export const BLOCK_TYPES_HEADING = 'Tipos de bloco permitidos';

/** Uma linha só: quebra de linha e espaços repetidos viram um espaço. */
export function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

export type WriteRequestInputs = {
  brief: string;
  outline: ResearchRecipeOutput;
  sources: readonly { url: string; title: string }[];
  blockTypes: readonly WrittenBlockType[];
};

/**
 * O pedido livre da escrita: a pauta, o roteiro, as fontes e os tipos de bloco. Cada argumento,
 * fonte e tipo fica numa linha de lista, para o texto não abrir um bloco falso no pedido.
 */
export function writeRequest({ brief, outline, sources, blockTypes }: WriteRequestInputs): string {
  const sections = outline.sections.map((section) =>
    [`- ${oneLine(section.heading)}`, ...section.points.map((p) => `  - ${oneLine(p)}`)].join('\n'),
  );
  return [
    `Pauta: ${oneLine(brief)}`,
    `## ${OUTLINE_HEADING}\nÂngulo: ${oneLine(outline.angle)}\n\n${sections.join('\n')}`,
    `## ${SOURCES_HEADING}\n${sources.map((s) => `- ${oneLine(s.url)} — ${oneLine(s.title)}`).join('\n')}`,
    `## ${BLOCK_TYPES_HEADING}\n${blockTypes.map((type) => `- ${type}`).join('\n')}`,
  ].join('\n\n');
}

function inlineLinks(inlines: readonly Inline[]): string[] {
  return inlines.flatMap((inline) => (inline.type === 'link' ? [inline.href] : []));
}

function richTextLinks(content: RichText): string[] {
  return content.flatMap((node) =>
    node.type === 'list' ? node.items.flatMap(inlineLinks) : inlineLinks(node.children),
  );
}

/** Todo endereço que o corpo aponta: links do texto, da citação e das respostas, e a origem da citação. */
export function blockLinks(blocks: readonly WrittenBlock[]): string[] {
  return blocks.flatMap((block) => {
    switch (block.type) {
      case 'text':
        return richTextLinks(block.content);
      case 'quote':
        return [
          ...inlineLinks(block.content),
          ...(block.sourceUrl === undefined ? [] : [block.sourceUrl]),
        ];
      case 'faq':
        return block.items.flatMap((item) => inlineLinks(item.answer));
      case 'toc':
        return [];
    }
  });
}

/** O endereço como a URL o normaliza; o que não é URL absoluta (caminho do site) fica como veio. */
export function normalizeUrl(address: string): string {
  try {
    return new URL(address).href;
  } catch {
    return address;
  }
}

/** Os endereços do corpo que não estão entre as fontes, sem repetição. */
export function linksOutsideSources(
  blocks: readonly WrittenBlock[],
  sources: readonly { url: string }[],
): string[] {
  const allowed = new Set(sources.map((source) => normalizeUrl(source.url)));
  return [...new Set(blockLinks(blocks))].filter((href) => !allowed.has(normalizeUrl(href)));
}

export const articleWriteRecipe: Recipe<ArticleWriteOutput> = {
  id: WRITE_RECIPE_ID,
  version: 1,
  requiredSections: ['theme_audience', 'editorial_style'],
  outputSchema: ArticleWriteOutputSchema,
  factsFromSources: true,
  instructions: [
    `Escreva o artigo do site sobre a pauta em "${REQUEST_LABEL}", seguindo o ângulo e as seções do "${OUTLINE_HEADING}", na ordem dada.`,
    'Os fatos, dados e exemplos vêm dos argumentos do roteiro; não acrescente o que não está nele, no perfil ou no material de consulta.',
    `Quando houver "${REFERENCES_LABEL}", use o que os anexos trazem no texto: eles complementam o roteiro.`,
    '`title` é o título do artigo, e `description` resume em uma ou duas frases o que o leitor encontra nele.',
    `\`blocks\` é o corpo, só com os tipos de "${BLOCK_TYPES_HEADING}". \`text\`: intertítulos de nível 2 para as seções e de nível 3 para as subdivisões, parágrafos e listas. \`toc\`: o sumário, no máximo um, depois da introdução. \`quote\`: citação de um trecho do material, com quem disse em \`attribution\`. \`faq\`: perguntas frequentes com respostas curtas, no fim do artigo.`,
    `Links (\`link\` no texto e \`sourceUrl\` na citação) só para endereços de "${SOURCES_HEADING}", escritos exatamente como lá; nenhum outro endereço, nem caminho do próprio site.`,
    'Siga o tema e o público e a linha editorial do perfil. Escreva em português do Brasil.',
  ].join('\n'),
};
