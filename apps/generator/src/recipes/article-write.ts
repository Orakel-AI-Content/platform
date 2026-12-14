// Receita de escrita do artigo (workspace#171, R2 e R3; platform#1173): a segunda etapa do
// pipeline `article`. Com o roteiro e as fontes da pesquisa (no bloco do pedido), o perfil, os
// anexos (no material de consulta) e a instrução extra, devolve o título, a descrição e o corpo
// em blocos. Não lê a web: escreve a partir do que a pesquisa já leu, e usa como fato o que está
// no material (`factsFromSources`).
//
// Os blocos do corpo são os do @orakel/content-model/v1, sem o número do bloco (`n`), que a etapa
// atribui. O modelo, porém, não escreve a árvore do texto rico: escreve o texto em Markdown
// restrito (`rich-markdown.ts`), e a etapa converte e confere pelo schema do bloco
// (`toWrittenBlocks`). Com a árvore, o schema da saída estruturada passava do limite da gramática
// da Anthropic e toda chamada voltava 400 ("The compiled grammar is too large"). O contrato não
// depende do modelo de conteúdo, por isso os schemas ficam aqui. O `outputSchema` da receita
// aceita todo tipo que o motor escreve; a etapa pede ao modelo o schema estreitado aos tipos do
// pedido.
import {
  FaqBlockSchema,
  QuoteBlockSchema,
  TextBlockSchema,
  TocBlockSchema,
  type Inline,
  type RichText,
} from '@orakel/content-model/v1';
import { WRITE_RECIPE_ID, type ResearchOutline } from '@orakel/generator-contract';
import { z } from 'zod';
import { REFERENCES_LABEL, REQUEST_LABEL } from './prompt.ts';
import {
  inlinesToMarkdown,
  markdownToInlines,
  markdownToRichText,
  richTextToMarkdown,
} from './rich-markdown.ts';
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

const required = () => z.string().trim().min(1);

/** Os blocos como o modelo os escreve: o texto rico vai em Markdown restrito, numa string. */
export const MODEL_BLOCKS = {
  text: z.object({ type: z.literal('text'), markdown: required() }),
  toc: z.object({ type: z.literal('toc'), title: required().optional() }),
  quote: z.object({
    type: z.literal('quote'),
    text: required(),
    attribution: required().optional(),
    sourceUrl: required().optional(),
  }),
  faq: z.object({
    type: z.literal('faq'),
    items: z.array(z.object({ question: required(), answer: required() })).min(1),
  }),
} as const satisfies Record<WrittenBlockType, z.ZodType>;

/** Um bloco como o modelo o escreve. */
export type ModelBlock = z.infer<(typeof MODEL_BLOCKS)[WrittenBlockType]>;

/** A saída da receita, como o modelo a escreve. */
export type ArticleWriteOutput = {
  title: string;
  description: string;
  blocks: ModelBlock[];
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
  const [first, ...rest] = types.map((type) => MODEL_BLOCKS[type]);
  return z.object({
    title: required(),
    description: required(),
    blocks: z.array(z.discriminatedUnion('type', [first!, ...rest])).min(1),
  });
}

export const ArticleWriteOutputSchema = articleWriteSchema(['text', 'toc', 'quote', 'faq']);

/** Uma linha só: quebra de linha e espaços repetidos viram um espaço. */
export function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** O bloco do modelo no formato do modelo de conteúdo, ainda sem conferir. */
function fromModel(block: ModelBlock): Record<string, unknown> {
  switch (block.type) {
    case 'text':
      return { type: 'text', content: markdownToRichText(block.markdown) };
    case 'toc':
      return { type: 'toc', ...(block.title === undefined ? {} : { title: oneLine(block.title) }) };
    case 'quote':
      return {
        type: 'quote',
        content: markdownToInlines(block.text),
        ...(block.attribution === undefined ? {} : { attribution: oneLine(block.attribution) }),
        ...(block.sourceUrl === undefined ? {} : { sourceUrl: block.sourceUrl.trim() }),
      };
    case 'faq':
      return {
        type: 'faq',
        items: block.items.map(({ question, answer }) => ({
          question: oneLine(question),
          answer: markdownToInlines(answer),
        })),
      };
  }
}

export type WrittenBlocksResult =
  { ok: true; blocks: WrittenBlock[] } | { ok: false; issues: string[] };

/**
 * Os blocos do modelo convertidos ao modelo de conteúdo e conferidos pelo schema de cada bloco
 * (texto vazio depois da conversão, link com endereço inválido). Devolve os problemas, com o
 * caminho do bloco, quando algum não passa.
 */
export function toWrittenBlocks(blocks: readonly ModelBlock[]): WrittenBlocksResult {
  const written: WrittenBlock[] = [];
  const issues: string[] = [];
  blocks.forEach((block, index) => {
    const parsed = WRITTEN_BLOCKS[block.type].safeParse(fromModel(block));
    if (parsed.success) {
      written.push(parsed.data);
    } else {
      issues.push(
        ...parsed.error.issues.map(
          (issue) =>
            `blocks.${[String(index), ...issue.path.map(String)].join('.')}: ${issue.code}`,
        ),
      );
    }
  });
  return issues.length === 0 ? { ok: true, blocks: written } : { ok: false, issues };
}

/** O bloco do modelo de conteúdo como o modelo o escreve: o inverso do `toWrittenBlocks`. */
export function toModelBlock(block: WrittenBlock): ModelBlock {
  switch (block.type) {
    case 'text':
      return { type: 'text', markdown: richTextToMarkdown(block.content) };
    case 'toc':
      return { type: 'toc', ...(block.title === undefined ? {} : { title: block.title }) };
    case 'quote':
      return {
        type: 'quote',
        text: inlinesToMarkdown(block.content),
        ...(block.attribution === undefined ? {} : { attribution: block.attribution }),
        ...(block.sourceUrl === undefined ? {} : { sourceUrl: block.sourceUrl }),
      };
    case 'faq':
      return {
        type: 'faq',
        items: block.items.map(({ question, answer }) => ({
          question,
          answer: inlinesToMarkdown(answer),
        })),
      };
  }
}

export const OUTLINE_HEADING = 'Roteiro da pesquisa';
export const SOURCES_HEADING = 'Fontes da pesquisa';
export const BLOCK_TYPES_HEADING = 'Tipos de bloco permitidos';

export type WriteRequestInputs = {
  brief: string;
  outline: ResearchOutline;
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
  version: 2,
  requiredSections: ['theme_audience', 'editorial_style'],
  outputSchema: ArticleWriteOutputSchema,
  factsFromSources: true,
  instructions: [
    `Escreva o artigo do site sobre a pauta em "${REQUEST_LABEL}", seguindo o ângulo e as seções do "${OUTLINE_HEADING}", na ordem dada.`,
    'Os fatos, dados e exemplos vêm dos argumentos do roteiro; não acrescente o que não está nele, no perfil ou no material de consulta.',
    `Quando houver "${REFERENCES_LABEL}", use o que os anexos trazem no texto: eles complementam o roteiro.`,
    '`title` é o título do artigo, e `description` resume em uma ou duas frases o que o leitor encontra nele.',
    `\`blocks\` é o corpo, só com os tipos de "${BLOCK_TYPES_HEADING}". \`text\`: o texto em \`markdown\`, com intertítulos de nível 2 (\`## \`) para as seções e de nível 3 (\`### \`) para as subdivisões, parágrafos e listas. \`toc\`: o sumário, no máximo um, depois da introdução. \`quote\`: em \`text\`, um trecho do material, com quem disse em \`attribution\`. \`faq\`: perguntas frequentes com respostas curtas, no fim do artigo.`,
    'O Markdown (`markdown` do texto, `text` da citação e `answer` do FAQ) só usa: `## ` e `### ` no início da linha, parágrafos separados por linha em branco, itens com `- ` ou `1. `, `**negrito**`, `*itálico*`, `` `código` `` e `[texto](endereço)`. Nada de HTML, tabela, imagem, título de nível 1 ou citação com `>`. A citação e a resposta do FAQ têm uma linha só, sem intertítulo nem lista.',
    `Links (\`[texto](endereço)\` no Markdown e \`sourceUrl\` na citação) só para endereços de "${SOURCES_HEADING}", escritos exatamente como lá; nenhum outro endereço, nem caminho do próprio site.`,
    'Siga o tema e o público e a linha editorial do perfil. Escreva em português do Brasil.',
  ].join('\n'),
};
