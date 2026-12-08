// Pipeline do artigo (workspace#171): a produção real de um artigo, etapa por etapa — pesquisa
// (platform#1172), escrita (platform#1173), SEO (platform#1174), plano de imagens (platform#1200),
// imagens (platform#1201), avaliação (platform#1182) e entrega (platform#1175). É o padrão do
// Backoffice (GENERATOR_ARTICLE_PIPELINE): a geração diária e o disparo de uma pauta o pedem.
//
// `research`: a receita de pesquisa, pela leitura externa (`callRecipeWithWeb`), com a pauta no
// bloco do pedido e os anexos no material de consulta, nunca no `system`. Grava o roteiro e as
// fontes, que são exatamente as páginas que as ferramentas consultaram na chamada, nunca as que o
// modelo cita. Sem nenhuma página, o roteiro não tem em que se apoiar: a etapa falha e tenta de
// novo. PROVISÓRIO (platform#1259; sai na workspace#202): com provedor sem busca no motor, a
// leitura externa vai sem ferramentas; a etapa grava o roteiro, a lista de fontes vazia e
// `searched: false`, e só nesse caso as etapas seguintes aceitam a pesquisa sem fonte.
//
// `write`: a receita de escrita, pela chamada sem web (`callRecipe`), com o roteiro, as fontes e os
// tipos de bloco no bloco do pedido e os anexos no material de consulta. O corpo só tem os tipos
// do pedido que o motor escreve: sem nenhum (ou sem a lista), a etapa falha antes da chamada paga.
// Link do corpo fora das fontes da pesquisa faz a etapa falhar e tentar de novo. Grava o título, a
// descrição e os blocos, numerados a partir de 1.
//
// `seo`: a receita de SEO, pela chamada sem web, com o artigo escrito e as categorias e tags do
// site (lidas pelo `readPublished`) no bloco do pedido. Site sem categoria não produz artigo: a
// etapa falha antes da chamada paga. O modelo escolhe por lista fechada de ids (schema estreitado),
// e título e descrição acima dos limites são saída inválida: a etapa não conclui e tenta de novo.
// Grava o título e a descrição de SEO, os ids escolhidos e, à parte, as sugestões de categoria ou
// tag nova que não repetem uma do site; quem revisa decide se viram taxonomia.
//
// `image-plan` (platform#1200): a receita do plano de imagens, pela chamada sem web, com o artigo
// escrito, cada bloco com o seu número, no bloco do pedido, e o estilo visual do perfil (sem ele,
// a etapa falha antes da chamada paga). O schema é estreitado ao máximo de imagens do corpo do
// motor (ARTICLE_BODY_IMAGES_MAX), ou a zero quando o pedido não traz o bloco `image` entre os
// tipos do site: imagem a mais é saída inválida. Posição que não é o número de um bloco escrito,
// ou repetida, faz a etapa falhar e tentar de novo. Grava a capa e as imagens do corpo (descrição,
// texto alternativo e posição); não gera imagem nenhuma.
//
// `images` (platform#1201): sem receita, gera e guarda, uma de cada vez, a capa e cada imagem do
// corpo do plano: o pedido é a descrição do plano seguida do estilo visual do perfil, a capa em
// 16:9 e o corpo em 4:3, pelo `generateImage` do contexto (execução ligada à etapa, com o custo
// por imagem), e a imagem vira mídia do site pelo `storeImage`. Imagem nunca para a produção: o
// StageError de uma delas (geração ou guarda) fica anotado em `failures`, e a etapa segue para a
// próxima e conclui mesmo sem nenhuma. Erro de outro tipo é bug e faz a etapa falhar. Grava a capa
// (ou nulo) e as imagens do corpo com o id da mídia, o texto alternativo e a posição.
//
// `assess`: a receita de avaliação (workspace#172, platform#1182), pela chamada sem web, numa
// chamada só. O código calcula os fatos exatos do artigo escrito (tamanho, blocos, links internos
// e trechos repetidos contra o snapshot do `readPublished`) e os leva no bloco do pedido, com o
// artigo; as fontes da pesquisa e os anexos vão no material de consulta. Grava a avaliação, no
// formato do contrato. A nota só informa: com qualquer nota, a produção segue para a etapa
// seguinte, e a etapa nunca reescreve nem descarta o artigo.
//
// `deliver`: sem chamada paga, monta o artigo com o título, a descrição e os blocos da `write`, o
// SEO, as categorias e as tags da `seo`, o autor do pedido e as imagens da `images`
// (platform#1202): a capa com o texto alternativo, quando foi guardada, e cada imagem do corpo
// como bloco `image` logo depois do bloco do plano, só se o pedido traz o bloco `image` entre os
// tipos do site. Entrega ao Backoffice, que o cria "em revisão", com a avaliação da `assess` no
// mesmo pedido (platform#1184), guardada na versão criada. Sem o resultado da `images` ou da
// `assess` válido, a etapa falha antes de entregar. O slug sai do título; se o Backoffice recusar
// só porque o slug já está em uso no site, a etapa entrega de novo com o id da produção no fim do
// slug. Qualquer outra recusa faz a etapa falhar, com os códigos das issues no motivo. Grava o
// `contentId`, que vira o da produção.
import {
  type ArticleAssessment,
  ArticleAssessmentSchema,
  ImagePlanRecipeOutputSchema,
  ResearchRecipeOutputSchema,
  TaxonomySuggestionSchema,
} from '@orakel/generator-contract';
import { z } from 'zod';
import { DeliveryRefusedError, type DeliveredContent } from '../backoffice/contents.ts';
import type { ImageAspectRatio } from '../llm/image.ts';
import {
  articleAssessRecipe,
  articleFacts,
  assessReferences,
  assessRequest,
  type AssessRequestInputs,
} from '../recipes/article-assess.ts';
import {
  articleImagePlanRecipe,
  imagePlanRequest,
  imagePlanSchema,
  invalidPositions,
} from '../recipes/article-image-plan.ts';
import { articleResearchRecipe } from '../recipes/article-research.ts';
import {
  articleSeoRecipe,
  articleSeoSchema,
  newSuggestions,
  seoRequest,
  siteTaxonomies,
} from '../recipes/article-seo.ts';
import {
  articleWriteRecipe,
  articleWriteSchema,
  linksOutsideSources,
  WRITTEN_BLOCKS,
  writeRequest,
  writtenBlockTypes,
} from '../recipes/article-write.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { missingSections, sectionText } from '../recipes/recipe.ts';
import { StageError, type Pipeline, type Stage, type StageContext } from './pipeline.ts';

export const ARTICLE_PIPELINE_ID = 'article';
export const RESEARCH_STAGE_ID = 'research';
export const WRITE_STAGE_ID = 'write';
export const SEO_STAGE_ID = 'seo';
export const IMAGE_PLAN_STAGE_ID = 'image-plan';
export const IMAGES_STAGE_ID = 'images';
export const ASSESS_STAGE_ID = 'assess';
export const DELIVER_STAGE_ID = 'deliver';

/**
 * O resultado gravado pela etapa `research`, como a `write` o lê.
 *
 * PROVISÓRIO (platform#1259; sai na workspace#202, que volta ao `sources.min(1)` sem condição):
 * `searched: false` marca a pesquisa que rodou sem web, e só ela pode vir sem fonte. Sem o campo
 * (resultado gravado antes dele, ou pesquisa com busca), a fonte continua obrigatória.
 */
export const ResearchResultSchema = z
  .object({
    outline: ResearchRecipeOutputSchema,
    sources: z.array(z.object({ url: z.string(), title: z.string() })),
    searched: z.boolean().optional(),
  })
  .refine(({ sources, searched }) => searched === false || sources.length > 0, {
    path: ['sources'],
    message: 'Pesquisa com busca na web exige ao menos uma fonte',
  });

export const researchStage: Stage = {
  id: RESEARCH_STAGE_ID,
  run: async ({ request, callRecipeWithWeb }) => {
    const missing = missingSections(articleResearchRecipe, request.profile);
    if (missing.length > 0) {
      throw new StageError(`Perfil sem as seções exigidas: ${missing.join(', ')}`);
    }
    const prompt = buildRecipePrompt(
      articleResearchRecipe,
      request.profile,
      request.extraInstructions,
      request.attachments,
      request.brief,
    );
    const { output, pages, searched } = await callRecipeWithWeb(articleResearchRecipe, prompt);
    // PROVISÓRIO (platform#1259; sai na workspace#202): sem busca no provedor, o roteiro segue
    // sem fonte, com a marca no resultado. Com busca, a página continua obrigatória.
    if (!searched) return { outline: output, sources: [], searched: false };
    if (pages.length === 0) throw new StageError('Pesquisa sem nenhuma página consultada');
    return {
      outline: output,
      sources: pages.map(({ url, title }) => ({ url, title })),
    };
  },
};

export const writeStage: Stage = {
  id: WRITE_STAGE_ID,
  run: async ({ request, previous, callRecipe }) => {
    const missing = missingSections(articleWriteRecipe, request.profile);
    if (missing.length > 0) {
      throw new StageError(`Perfil sem as seções exigidas: ${missing.join(', ')}`);
    }
    if (request.blockTypes === undefined) {
      throw new StageError('Pedido sem os tipos de bloco do site');
    }
    const [first, ...rest] = writtenBlockTypes(request.blockTypes);
    if (first === undefined) {
      throw new StageError(
        `Nenhum tipo de bloco do site é escrito pelo motor: ${request.blockTypes.join(', ')}`,
      );
    }
    const types = [first, ...rest] as const;
    const research = ResearchResultSchema.safeParse(previous[RESEARCH_STAGE_ID]);
    if (!research.success) throw new StageError('Resultado da pesquisa ausente ou inválido');
    const { outline, sources } = research.data;

    const recipe = { ...articleWriteRecipe, outputSchema: articleWriteSchema(types) };
    const prompt = buildRecipePrompt(
      recipe,
      request.profile,
      request.extraInstructions,
      request.attachments,
      writeRequest({ brief: request.brief, outline, sources, blockTypes: types }),
    );
    const { title, description, blocks } = await callRecipe(recipe, prompt);
    const outside = linksOutsideSources(blocks, sources);
    if (outside.length > 0) {
      throw new StageError(`Link fora das fontes da pesquisa: ${outside.join(', ')}`);
    }
    return {
      title,
      description,
      blocks: blocks.map((block, index) => ({ n: index + 1, ...block })),
    };
  },
};

const blockNumber = { n: z.number().int().positive() };

/** O resultado gravado pela etapa `write`, como a `seo` e a `image-plan` o leem: com o número. */
export const WriteResultSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  blocks: z
    .array(
      z.discriminatedUnion('type', [
        WRITTEN_BLOCKS.text.extend(blockNumber),
        WRITTEN_BLOCKS.toc.extend(blockNumber),
        WRITTEN_BLOCKS.quote.extend(blockNumber),
        WRITTEN_BLOCKS.faq.extend(blockNumber),
      ]),
    )
    .min(1),
});

/** O resultado gravado pela etapa `seo`, como a `deliver` e a consulta das fontes e sugestões o leem. */
export const SeoResultSchema = z.object({
  seo: z.object({ title: z.string().min(1), description: z.string().min(1) }),
  categoryIds: z.array(z.number().int().positive()).min(1),
  tagIds: z.array(z.number().int().positive()),
  suggestions: z.array(TaxonomySuggestionSchema),
});

export const seoStage: Stage = {
  id: SEO_STAGE_ID,
  run: async ({ request, previous, callRecipe, readPublished }) => {
    const missing = missingSections(articleSeoRecipe, request.profile);
    if (missing.length > 0) {
      throw new StageError(`Perfil sem as seções exigidas: ${missing.join(', ')}`);
    }
    const written = WriteResultSchema.safeParse(previous[WRITE_STAGE_ID]);
    if (!written.success) throw new StageError('Resultado da escrita ausente ou inválido');
    const taxonomies = siteTaxonomies((await readPublished()).taxonomies);
    const [firstCategory, ...otherCategories] = taxonomies.categories.map(({ id }) => id);
    if (firstCategory === undefined) {
      throw new StageError('Site sem nenhuma categoria: o artigo não tem onde ser classificado');
    }

    const recipe = {
      ...articleSeoRecipe,
      outputSchema: articleSeoSchema(
        [firstCategory, ...otherCategories],
        taxonomies.tags.map(({ id }) => id),
      ),
    };
    const prompt = buildRecipePrompt(
      recipe,
      request.profile,
      request.extraInstructions,
      undefined,
      seoRequest({ article: written.data, taxonomies }),
    );
    const { title, description, categoryIds, tagIds, suggestions } = await callRecipe(
      recipe,
      prompt,
    );
    return {
      seo: { title, description },
      categoryIds: [...new Set(categoryIds)],
      tagIds: [...new Set(tagIds)],
      suggestions: newSuggestions(suggestions, taxonomies),
    };
  },
};

/** O resultado gravado pela etapa `image-plan`, como a geração das imagens (platform#1201) o lê. */
export const ImagePlanResultSchema = ImagePlanRecipeOutputSchema;

export const imagePlanStage: Stage = {
  id: IMAGE_PLAN_STAGE_ID,
  run: async ({ request, previous, callRecipe, bodyImagesMax }) => {
    const missing = missingSections(articleImagePlanRecipe, request.profile);
    if (missing.length > 0) {
      throw new StageError(`Perfil sem as seções exigidas: ${missing.join(', ')}`);
    }
    const written = WriteResultSchema.safeParse(previous[WRITE_STAGE_ID]);
    if (!written.success) throw new StageError('Resultado da escrita ausente ou inválido');
    // Site que não exibe o bloco de imagem: o plano só tem a capa.
    const max = request.blockTypes?.includes('image') === true ? bodyImagesMax : 0;

    const recipe = { ...articleImagePlanRecipe, outputSchema: imagePlanSchema(max) };
    const prompt = buildRecipePrompt(
      recipe,
      request.profile,
      request.extraInstructions,
      undefined,
      imagePlanRequest({ article: written.data, bodyImagesMax: max }),
    );
    const { cover, bodyImages } = await callRecipe(recipe, prompt);
    const invalid = invalidPositions(bodyImages, written.data.blocks);
    if (invalid.length > 0) {
      throw new StageError(
        `Imagem do corpo em posição fora do artigo ou repetida: ${invalid.join(', ')}`,
      );
    }
    return { cover, bodyImages };
  },
};

/** Proporção da capa: ocupa a largura do artigo e o cartão das listagens. */
export const COVER_ASPECT_RATIO: ImageAspectRatio = '16:9';

/** Proporção das imagens do corpo: mostra um passo ou um objeto na coluna do texto. */
export const BODY_IMAGE_ASPECT_RATIO: ImageAspectRatio = '4:3';

const storedImage = { mediaId: z.number().int().positive(), alt: z.string().min(1) };

/** O resultado gravado pela etapa `images`, como a entrega (platform#1202) o lê. */
export const ImagesResultSchema = z.object({
  /** A capa guardada; nula quando a geração ou a guarda dela falhou. */
  cover: z.object(storedImage).nullable(),
  /** As imagens do corpo guardadas, na ordem do plano; as que falharam ficam de fora. */
  bodyImages: z.array(z.object({ ...storedImage, afterBlock: z.number().int().positive() })),
  /** As que falharam: `cover` ou a posição da imagem do corpo, e o motivo. */
  failures: z.array(
    z.object({
      image: z.union([z.literal('cover'), z.number().int().positive()]),
      message: z.string(),
    }),
  ),
});

/** O pedido ao modelo de imagem: a descrição do plano e, se o perfil o tem, o estilo visual. */
export function imagePrompt(prompt: string, visualStyle: string): string {
  return visualStyle === '' ? prompt : `${prompt}\n\nEstilo visual: ${visualStyle}`;
}

export const imagesStage: Stage = {
  id: IMAGES_STAGE_ID,
  run: async ({ request, previous, generateImage, storeImage }) => {
    const plan = ImagePlanResultSchema.safeParse(previous[IMAGE_PLAN_STAGE_ID]);
    if (!plan.success) throw new StageError('Resultado do plano de imagens ausente ou inválido');
    const visualStyle = sectionText(request.profile, 'visual_style');
    const failures: z.infer<typeof ImagesResultSchema>['failures'] = [];

    // Gera e guarda uma imagem; o StageError vira falha anotada, e a etapa segue sem ela.
    const produce = async (
      image: 'cover' | number,
      prompt: string,
      aspectRatio: ImageAspectRatio,
    ): Promise<number | undefined> => {
      try {
        const generated = await generateImage(imagePrompt(prompt, visualStyle), { aspectRatio });
        return (await storeImage(generated)).mediaId;
      } catch (error) {
        if (!(error instanceof StageError)) throw error;
        failures.push({ image, message: error.message });
        return undefined;
      }
    };

    const { cover, bodyImages } = plan.data;
    const coverId = await produce('cover', cover.prompt, COVER_ASPECT_RATIO);
    const stored: z.infer<typeof ImagesResultSchema>['bodyImages'] = [];
    for (const { prompt, alt, afterBlock } of bodyImages) {
      const mediaId = await produce(afterBlock, prompt, BODY_IMAGE_ASPECT_RATIO);
      if (mediaId !== undefined) stored.push({ mediaId, alt, afterBlock });
    }
    return {
      cover: coverId === undefined ? null : { mediaId: coverId, alt: cover.alt },
      bodyImages: stored,
      failures,
    };
  },
};

/**
 * A avaliação de um artigo, a mesma nos pipelines `article` e `correction` (platform#1189): confere
 * as seções do perfil, calcula os fatos contra o publicado e chama a receita de avaliação, uma vez.
 * Quem chama diz de onde vêm o artigo e as fontes (a correção não tem pesquisa: lista vazia).
 */
export async function assessArticle(
  { request, callRecipe, readPublished }: StageContext,
  article: AssessRequestInputs['article'],
  sources: readonly { url: string; title: string }[],
): Promise<ArticleAssessment> {
  const missing = missingSections(articleAssessRecipe, request.profile);
  if (missing.length > 0) {
    throw new StageError(`Perfil sem as seções exigidas: ${missing.join(', ')}`);
  }
  const facts = articleFacts(article.blocks, await readPublished());

  const prompt = buildRecipePrompt(
    articleAssessRecipe,
    request.profile,
    request.extraInstructions,
    assessReferences(request.attachments, sources),
    assessRequest({ article, facts }),
  );
  return callRecipe(articleAssessRecipe, prompt);
}

/** O resultado gravado pela etapa `assess`, como a `deliver` o lê. */
export const AssessResultSchema = z.object({ assessment: ArticleAssessmentSchema });

export const assessStage: Stage = {
  id: ASSESS_STAGE_ID,
  run: async (context) => {
    const { previous } = context;
    const research = ResearchResultSchema.safeParse(previous[RESEARCH_STAGE_ID]);
    if (!research.success) throw new StageError('Resultado da pesquisa ausente ou inválido');
    const written = WriteResultSchema.safeParse(previous[WRITE_STAGE_ID]);
    if (!written.success) throw new StageError('Resultado da escrita ausente ou inválido');
    const assessment = await assessArticle(context, written.data, research.data.sources);
    return { assessment };
  },
};

/** Código com que o Backoffice recusa um slug já usado por outro conteúdo do site. */
export const SLUG_IN_USE_CODE = 'content.slug_in_use';

/** Tamanho máximo do slug derivado do título (o sufixo da colisão entra depois). */
export const SLUG_MAX_LENGTH = 80;

/** Slug de um título sem nenhuma letra ou número aproveitável. */
export const FALLBACK_SLUG = 'artigo';

/**
 * Slug do artigo: o título em kebab-case, sem acentos, cortado no limite sem terminar em hífen.
 * Sempre válido pelo `SlugSchema` do modelo de conteúdo.
 */
export function titleSlug(title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/, '');
  return slug === '' ? FALLBACK_SLUG : slug;
}

/**
 * Os blocos escritos com as imagens do corpo: cada uma logo depois do bloco de número `afterBlock`,
 * na ordem do plano, como bloco `image` com o texto alternativo. Sem o bloco `image` entre os tipos
 * do pedido, nenhuma entra. A numeração final é da `articleContent`.
 */
export function blocksWithImages(
  blocks: z.infer<typeof WriteResultSchema>['blocks'],
  bodyImages: z.infer<typeof ImagesResultSchema>['bodyImages'],
  blockTypes: readonly string[] | undefined,
): Readonly<Record<string, unknown>>[] {
  const images = blockTypes?.includes('image') === true ? bodyImages : [];
  return blocks.flatMap((block) => [
    block,
    ...images
      .filter(({ afterBlock }) => afterBlock === block.n)
      .map(({ mediaId, alt }) => ({ type: 'image', mediaId, alt })),
  ]);
}

/**
 * Artigo real, no formato do `content` da rota interna (`ContentSchema` sem o id): título,
 * descrição e blocos da escrita, com as imagens do corpo da etapa `images` (`blocksWithImages`),
 * SEO da etapa `seo`, as categorias seguidas das tags, o autor do pedido (sem ele, sem autor), o
 * slug do título e a capa com o texto alternativo (sem capa guardada, nenhum dos dois).
 */
export function articleContent(
  written: z.infer<typeof WriteResultSchema>,
  seo: z.infer<typeof SeoResultSchema>,
  images: z.infer<typeof ImagesResultSchema>,
  request: { readonly authorId?: number; readonly blockTypes?: readonly string[] },
  publishedAt: Date,
): DeliveredContent & { readonly slug: string } {
  const { authorId, blockTypes } = request;
  return {
    kind: 'article',
    slug: titleSlug(written.title),
    title: written.title,
    description: written.description,
    authorIds: authorId === undefined ? [] : [authorId],
    taxonomyIds: [...new Set([...seo.categoryIds, ...seo.tagIds])],
    publishedAt: publishedAt.toISOString(),
    seo: { title: seo.seo.title, description: seo.seo.description },
    ...(images.cover === null
      ? {}
      : { coverMediaId: images.cover.mediaId, coverAlt: images.cover.alt }),
    blocks: blocksWithImages(written.blocks, images.bodyImages, blockTypes).map((block, index) => ({
      ...block,
      n: index + 1,
    })),
  };
}

export const deliverStage: Stage = {
  id: DELIVER_STAGE_ID,
  run: async ({ productionId, request, previous, deliver }) => {
    const written = WriteResultSchema.safeParse(previous[WRITE_STAGE_ID]);
    if (!written.success) throw new StageError('Resultado da escrita ausente ou inválido');
    const seo = SeoResultSchema.safeParse(previous[SEO_STAGE_ID]);
    if (!seo.success) throw new StageError('Resultado do SEO ausente ou inválido');
    const images = ImagesResultSchema.safeParse(previous[IMAGES_STAGE_ID]);
    if (!images.success) throw new StageError('Resultado das imagens ausente ou inválido');
    const assessed = AssessResultSchema.safeParse(previous[ASSESS_STAGE_ID]);
    if (!assessed.success) throw new StageError('Resultado da avaliação ausente ou inválido');
    const { assessment } = assessed.data;
    const article = articleContent(written.data, seo.data, images.data, request, new Date());
    try {
      const { id } = await deliver(article, assessment);
      return { contentId: id };
    } catch (error) {
      // Só a colisão de slug tem saída aqui: outro conteúdo do site já usa o slug do título.
      const slugTaken =
        error instanceof DeliveryRefusedError &&
        error.codes.length === 1 &&
        error.codes[0] === SLUG_IN_USE_CODE;
      if (!slugTaken) throw error;
    }
    const { id } = await deliver(
      { ...article, slug: `${article.slug}-${String(productionId)}` },
      assessment,
    );
    return { contentId: id };
  },
};

export const articlePipeline: Pipeline = {
  id: ARTICLE_PIPELINE_ID,
  stages: [
    researchStage,
    writeStage,
    seoStage,
    imagePlanStage,
    imagesStage,
    assessStage,
    deliverStage,
  ],
};
