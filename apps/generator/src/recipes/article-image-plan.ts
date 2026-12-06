// Receita do plano de imagens do artigo (workspace#173, R1 a R4; platform#1200): a quarta etapa
// do pipeline `article`, depois da `seo`. Com o artigo escrito, cada bloco com o seu número (no
// bloco do pedido), e o estilo visual do perfil, devolve a descrição e o texto alternativo da capa
// e, de zero até o máximo do motor, as imagens do corpo, cada uma com a posição: o número do bloco
// depois do qual ela entra. Não gera imagem nenhuma; a etapa seguinte (platform#1201) gera.
//
// O schema base (teto fixo de imagens do corpo) fica no contrato; a etapa o estreita ao máximo do
// motor (ARTICLE_BODY_IMAGES_MAX), ou a zero quando o site não exibe o bloco `image`, no molde do
// estreitamento de ids da receita de SEO: imagem a mais é saída inválida, sem chegar ao resultado.
import {
  IMAGE_PLAN_ALT_MAX_LENGTH,
  IMAGE_PLAN_RECIPE_ID,
  ImagePlanRecipeOutputSchema,
  PlannedBodyImageSchema,
  type ImagePlanRecipeOutput,
  type PlannedBodyImage,
} from '@orakel/generator-contract';
import { z } from 'zod';
import { ARTICLE_HEADING, articleText } from './article-seo.ts';
import { oneLine, type WrittenBlock } from './article-write.ts';
import { REQUEST_LABEL } from './prompt.ts';
import type { Recipe } from './recipe.ts';

export const BODY_IMAGES_HEADING = 'Imagens do corpo';

/** Bloco do artigo escrito, como a etapa `write` o grava: com o número. */
export type NumberedBlock = WrittenBlock & { readonly n: number };

/** O schema da saída com as imagens do corpo limitadas a `max` (0 deixa só a capa). */
export function imagePlanSchema(max: number): z.ZodType<ImagePlanRecipeOutput> {
  return ImagePlanRecipeOutputSchema.extend({
    bodyImages: z.array(PlannedBodyImageSchema).max(max),
  });
}

/** A linha que marca o começo de um bloco no pedido. */
export function blockMarker(n: number): string {
  return `[Bloco ${String(n)}]`;
}

/**
 * O texto do artigo com o número de cada bloco: a marca do bloco e, abaixo, o texto dele (sem
 * links nem marcas, como no pedido do SEO); o sumário, que não tem texto próprio, vira só a marca.
 */
export function numberedArticleText(blocks: readonly NumberedBlock[]): string {
  return blocks
    .map((block) => {
      const text = articleText([block]);
      return text === '' ? `${blockMarker(block.n)} (sumário)` : `${blockMarker(block.n)}\n${text}`;
    })
    .join('\n\n');
}

export type ImagePlanRequestInputs = {
  article: { title: string; description: string; blocks: readonly NumberedBlock[] };
  bodyImagesMax: number;
};

/** O pedido livre do plano: o artigo com os blocos numerados e quantas imagens o corpo aceita. */
export function imagePlanRequest({ article, bodyImagesMax }: ImagePlanRequestInputs): string {
  const limit =
    bodyImagesMax === 0
      ? 'Nenhuma: o plano só tem a capa, e `bodyImages` fica vazio.'
      : `No máximo ${String(bodyImagesMax)}.`;
  return [
    `## ${ARTICLE_HEADING}\nTítulo: ${oneLine(article.title)}\nDescrição: ${oneLine(article.description)}\n\n${numberedArticleText(article.blocks)}`,
    `## ${BODY_IMAGES_HEADING}\n${limit}`,
  ].join('\n\n');
}

/**
 * As posições inválidas do plano: as que não são o número de um bloco escrito e as repetidas,
 * na ordem da saída e sem repetição; vazio quando todas valem.
 */
export function invalidPositions(
  bodyImages: readonly PlannedBodyImage[],
  blocks: readonly { n: number }[],
): number[] {
  const existing = new Set(blocks.map(({ n }) => n));
  const seen = new Set<number>();
  const invalid = new Set<number>();
  for (const { afterBlock } of bodyImages) {
    if (!existing.has(afterBlock) || seen.has(afterBlock)) invalid.add(afterBlock);
    seen.add(afterBlock);
  }
  return [...invalid];
}

export const articleImagePlanRecipe: Recipe<ImagePlanRecipeOutput> = {
  id: IMAGE_PLAN_RECIPE_ID,
  version: 1,
  requiredSections: ['theme_audience', 'visual_style'],
  outputSchema: ImagePlanRecipeOutputSchema,
  instructions: [
    `Planeje as imagens do artigo de "${ARTICLE_HEADING}", em "${REQUEST_LABEL}". Não gere imagem: descreva cada uma para um modelo de imagem.`,
    '`cover` é a capa, obrigatória: em `prompt`, a cena que resume o assunto do artigo, descrita para o modelo de imagem (o que aparece, o enquadramento, a luz), sem texto, letra, logotipo ou marca na imagem.',
    `\`alt\` é o texto alternativo, para quem não vê a imagem: diga em uma frase curta, com até ${String(IMAGE_PLAN_ALT_MAX_LENGTH)} caracteres, o que a imagem mostra, sem começar com "imagem de" ou "foto de".`,
    `\`bodyImages\`: as imagens do corpo, até o máximo de "${BODY_IMAGES_HEADING}". Só ponha uma imagem onde ela ajuda o leitor a entender o trecho (um passo, um objeto, um resultado); nenhuma, se nenhuma ajudar. Cada uma tem \`prompt\` e \`alt\` como a capa e \`afterBlock\`, o número de um bloco do artigo (a marca [Bloco N]) depois do qual ela entra; nunca duas no mesmo bloco.`,
    'Siga o estilo visual do perfil em todas as imagens, para que pareçam do mesmo site, e o tema e o público. Escreva o texto alternativo em português do Brasil.',
  ].join('\n'),
};
