// Receita de correção do artigo (workspace#172, R4; platform#1188): a etapa `correct` do pipeline
// `correction`. Com a versão devolvida e o comentário de quem revisou (no bloco do pedido), o
// perfil e a instrução extra, devolve o artigo corrigido: título, descrição, SEO e o corpo,
// mudando só o necessário para atender ao comentário.
//
// No molde do `correct.ts` do Backoffice (workspace#95), que sai na workspace#188: o modelo vê só
// os blocos dos tipos que o motor escreve, cada um com o seu número (`n`). Bloco devolvido com
// `n` mantém ou altera aquele bloco; sem `n`, é novo; o que não volta é removido. Os blocos que o
// motor não escreve (como as imagens) não vão ao modelo e voltam depois do último bloco escrito
// que os precedia e sobreviveu (no início, se nenhum). Slug, autores, taxonomias, capa e datas
// são os da versão devolvida.
//
// Como na escrita, o modelo lê e escreve o texto rico em Markdown restrito (`rich-markdown.ts`):
// o artigo atual vai ao pedido já convertido (`toModelBlock`), e a etapa converte a resposta de
// volta e a confere pelos blocos do @orakel/content-model/v1 (`toCorrectedBlocks`). O
// `outputSchema` da receita aceita todo tipo que o motor escreve, e a etapa pede ao modelo o
// schema estreitado aos tipos do pedido.
import { ContentSchema, type Block, type Content } from '@orakel/content-model/v1';
import { CORRECT_RECIPE_ID } from '@orakel/generator-contract';
import { z } from 'zod';
import {
  BLOCK_TYPES_HEADING,
  MODEL_BLOCKS,
  toModelBlock,
  toWrittenBlocks,
  type WrittenBlock,
  type WrittenBlockType,
} from './article-write.ts';
import { REQUEST_LABEL } from './prompt.ts';
import type { Recipe } from './recipe.ts';

/** A versão do artigo como o Backoffice a guarda: o conteúdo sem o id. */
export type ArticleVersion = Omit<Content, 'id'>;

const BlockNumber = z.number().int().positive();

/**
 * Bloco corrigido no formato do modelo de conteúdo, com o número opcional: com ele, mantido ou
 * alterado; sem, novo.
 */
export type CorrectedBlock = WrittenBlock & { n?: number };

/** Os blocos que o motor escreve como o modelo os escreve, com o número opcional. */
const CORRECTED_MODEL_BLOCKS = {
  text: MODEL_BLOCKS.text.extend({ n: BlockNumber.optional() }),
  toc: MODEL_BLOCKS.toc.extend({ n: BlockNumber.optional() }),
  quote: MODEL_BLOCKS.quote.extend({ n: BlockNumber.optional() }),
  faq: MODEL_BLOCKS.faq.extend({ n: BlockNumber.optional() }),
} as const satisfies Record<WrittenBlockType, z.ZodType>;

/** Bloco corrigido como o modelo o escreve. */
export type CorrectedModelBlock = z.infer<(typeof CORRECTED_MODEL_BLOCKS)[WrittenBlockType]>;

type Seo = { title?: string | undefined; description?: string | undefined } | undefined;

/** A saída da receita, como o modelo a escreve. */
export type ArticleCorrectOutput = {
  title: string;
  description: string;
  seo?: Seo;
  blocks: CorrectedModelBlock[];
};

/** O artigo corrigido no formato do modelo de conteúdo, como o `mergeCorrection` o recebe. */
export type CorrectedArticle = Omit<ArticleCorrectOutput, 'blocks'> & { blocks: CorrectedBlock[] };

/** O schema da saída com o corpo restrito aos tipos dados (ao menos um). */
export function articleCorrectSchema(
  types: readonly [WrittenBlockType, ...WrittenBlockType[]],
): z.ZodType<ArticleCorrectOutput> {
  const [first, ...rest] = types.map((type) => CORRECTED_MODEL_BLOCKS[type]);
  return z.object({
    title: z.string().trim().min(1),
    description: z.string().trim().min(1),
    seo: z
      .object({
        title: z.string().trim().min(1).optional(),
        description: z.string().trim().min(1).optional(),
      })
      .optional(),
    blocks: z.array(z.discriminatedUnion('type', [first!, ...rest])).min(1),
  });
}

export const ArticleCorrectOutputSchema = articleCorrectSchema(['text', 'toc', 'quote', 'faq']);

/**
 * A saída do modelo no formato do modelo de conteúdo: os blocos convertidos do Markdown e
 * conferidos, cada um com o número que o modelo deu. Devolve os problemas quando algum não passa.
 */
export function toCorrectedArticle(
  output: ArticleCorrectOutput,
): { ok: true; article: CorrectedArticle } | { ok: false; issues: string[] } {
  // A conversão monta cada bloco de novo, sem o número; ele volta abaixo, pela posição.
  const converted = toWrittenBlocks(output.blocks);
  if (!converted.ok) return converted;
  const blocks = converted.blocks.map((block, index): CorrectedBlock => {
    const n = output.blocks[index]?.n;
    return n === undefined ? block : { ...block, n };
  });
  return { ok: true, article: { ...output, blocks } };
}

export const COMMENT_HEADING = 'Comentário de quem revisou';
export const ARTICLE_HEADING = 'Artigo atual';

/** Uma linha só: quebra de linha e espaços repetidos viram um espaço. */
function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/**
 * Versão devolvida, conferida pelo modelo de conteúdo (com um id provisório, que a versão não
 * tem). Devolve a versão sem o id, ou os problemas encontrados.
 */
export function parseVersion(
  data: Readonly<Record<string, unknown>>,
): { ok: true; version: ArticleVersion } | { ok: false; issues: string[] } {
  const parsed = ContentSchema.safeParse({ ...data, id: 1 });
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`),
    };
  }
  const version: Partial<Content> = { ...parsed.data };
  delete version.id;
  return { ok: true, version: version as ArticleVersion };
}

/** O que vai ao modelo: título, descrição, SEO e só os blocos dos tipos que ele pode escrever. */
export function currentArticle(version: ArticleVersion, types: readonly WrittenBlockType[]) {
  const allowed = new Set<string>(types);
  return {
    title: version.title,
    description: version.description,
    seo: { title: version.seo?.title, description: version.seo?.description },
    blocks: version.blocks.filter((block) => allowed.has(block.type)),
  };
}

/** O artigo atual como o modelo o lê: os blocos com o número e o texto rico em Markdown. */
export function articleForModel(version: ArticleVersion, types: readonly WrittenBlockType[]) {
  const article = currentArticle(version, types);
  return {
    ...article,
    blocks: article.blocks.map((block) => ({
      n: block.n,
      ...toModelBlock(block as WrittenBlock),
    })),
  };
}

export type CorrectRequestInputs = {
  comment: string;
  version: ArticleVersion;
  blockTypes: readonly WrittenBlockType[];
};

/**
 * O pedido livre da correção: o comentário, o artigo atual e os tipos de bloco. O comentário fica
 * numa linha e o artigo em JSON de uma linha, para nenhum dos dois abrir um bloco falso no pedido.
 */
export function correctRequest({ comment, version, blockTypes }: CorrectRequestInputs): string {
  return [
    `## ${COMMENT_HEADING}\n${oneLine(comment)}`,
    `## ${ARTICLE_HEADING}\n${JSON.stringify(articleForModel(version, blockTypes))}`,
    `## ${BLOCK_TYPES_HEADING}\n${blockTypes.map((type) => `- ${type}`).join('\n')}`,
  ].join('\n\n');
}

/** Bloco do corpo corrigido: do modelo (novo ou com `n`) ou preservado da versão. */
type Entry = { block: CorrectedBlock; fresh: boolean } | { block: Block; preserved: true };

export type MergeResult = { ok: true; content: ArticleVersion } | { ok: false; issues: string[] };

/**
 * O artigo corrigido sobre a versão devolvida: os blocos do modelo, na ordem dele, com os blocos
 * dos tipos fora de `types` reinseridos depois do bloco escrito que os precedia (ou do anterior
 * que sobreviveu; no início, se nenhum). Bloco novo ganha o número seguinte ao maior da versão.
 * `n` que não é de bloco escrito da versão, ou repetido, e o resultado fora do modelo de conteúdo
 * voltam como problemas.
 */
export function mergeCorrection(
  version: ArticleVersion,
  corrected: CorrectedArticle,
  types: readonly WrittenBlockType[],
): MergeResult {
  const allowed = new Set<string>(types);
  const editable = new Set(
    version.blocks.filter((block) => allowed.has(block.type)).map((block) => block.n),
  );
  const issues: string[] = [];
  const seen = new Set<number>();
  corrected.blocks.forEach((block, index) => {
    if (block.n === undefined) return;
    if (!editable.has(block.n)) {
      issues.push(
        `blocks.${String(index)}.n: o bloco ${String(block.n)} não é um bloco escrito da versão`,
      );
    } else if (seen.has(block.n)) {
      issues.push(`blocks.${String(index)}.n: o bloco ${String(block.n)} aparece mais de uma vez`);
    }
    seen.add(block.n);
  });
  if (issues.length > 0) return { ok: false, issues };

  // Âncora de cada bloco preservado: o último bloco escrito anterior a ele que sobreviveu.
  const groups = new Map<number | null, Block[]>();
  let anchor: number | null = null;
  for (const block of version.blocks) {
    if (allowed.has(block.type)) {
      if (seen.has(block.n)) anchor = block.n;
      continue;
    }
    groups.set(anchor, [...(groups.get(anchor) ?? []), block]);
  }
  const preserved = (key: number | null): Entry[] =>
    (groups.get(key) ?? []).map((block) => ({ block, preserved: true }));

  const entries: Entry[] = [...preserved(null)];
  for (const block of corrected.blocks) {
    entries.push({ block, fresh: block.n === undefined });
    if (block.n !== undefined) entries.push(...preserved(block.n));
  }

  let next = Math.max(0, ...version.blocks.map((block) => block.n)) + 1;
  const blocks = entries.map((entry) => {
    if ('preserved' in entry || !entry.fresh) return entry.block;
    return { ...entry.block, n: next++ };
  });

  const seo = {
    ...version.seo,
    ...(corrected.seo?.title === undefined ? {} : { title: corrected.seo.title }),
    ...(corrected.seo?.description === undefined ? {} : { description: corrected.seo.description }),
  };
  const candidate: Partial<ArticleVersion> = {
    ...version,
    title: corrected.title,
    description: corrected.description,
    seo,
    blocks: blocks as Block[],
  };
  if (Object.keys(seo).length === 0) delete candidate.seo;
  const parsed = parseVersion(candidate);
  return parsed.ok ? { ok: true, content: parsed.version } : parsed;
}

export const articleCorrectRecipe: Recipe<ArticleCorrectOutput> = {
  id: CORRECT_RECIPE_ID,
  version: 2,
  requiredSections: ['theme_audience', 'editorial_style'],
  outputSchema: ArticleCorrectOutputSchema,
  instructions: [
    `Corrija o artigo de "${ARTICLE_HEADING}", em "${REQUEST_LABEL}", para atender ao "${COMMENT_HEADING}".`,
    'Mude só o necessário para atender ao comentário; o que ele não pede para mudar fica como está, com as mesmas palavras.',
    'Cada bloco do artigo atual tem um número `n`: para manter ou alterar um bloco, devolva-o com o mesmo `n`; bloco novo vai sem `n`; bloco que não voltar é removido.',
    `\`blocks\` só usa os tipos de "${BLOCK_TYPES_HEADING}". Imagens e outros blocos fora da lista não aparecem no artigo atual e são preservados: não os recrie nem os descreva.`,
    '`title` e `description` são o título e o resumo do artigo, corrigidos se o comentário pedir; `seo` traz o título e a descrição para buscadores só quando eles mudam.',
    'O texto dos blocos está em Markdown (`markdown` do texto, `text` da citação e `answer` do FAQ) e volta no mesmo Markdown, que só usa: `## ` e `### ` no início da linha, parágrafos separados por linha em branco, itens com `- ` ou `1. `, `**negrito**`, `*itálico*`, `` `código` `` e `[texto](endereço)`. Nada de HTML. A citação e a resposta do FAQ têm uma linha só.',
    'Não acrescente fatos nem links que não estejam no artigo atual ou no comentário.',
    'Siga o tema e o público e a linha editorial do perfil. Escreva em português do Brasil.',
  ].join('\n'),
};
