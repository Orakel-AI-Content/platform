import { CORRECT_RECIPE_ID } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import {
  IMAGE_BLOCK,
  RETURNED_VERSION,
  paragraph,
  textBlock,
} from '../testing/correction-version.ts';
import {
  ARTICLE_HEADING,
  ArticleCorrectOutputSchema,
  COMMENT_HEADING,
  articleCorrectRecipe,
  articleCorrectSchema,
  correctRequest,
  currentArticle,
  mergeCorrection,
  parseVersion,
  toCorrectedArticle,
  type ArticleCorrectOutput,
  type CorrectedArticle,
} from './article-correct.ts';
import { BLOCK_TYPES_HEADING } from './article-write.ts';
import { REQUEST_LABEL, buildRecipePrompt } from './prompt.ts';
import { getRecipe } from './registry.ts';

const HEAD = {
  title: 'Poda de roseiras no fim do inverno',
  description: 'Quando e como podar roseiras.',
};

/** O artigo corrigido como o modelo o escreve, com o texto em Markdown. */
const modelOutput = (blocks: ArticleCorrectOutput['blocks']): ArticleCorrectOutput => ({
  ...HEAD,
  blocks,
});

/** O artigo corrigido já no formato do modelo de conteúdo, como a junção o recebe. */
const corrected = (blocks: CorrectedArticle['blocks']): CorrectedArticle => ({ ...HEAD, blocks });

const markdownBlock = (n: number, markdown: string) => ({ n, type: 'text' as const, markdown });

describe('receita de correção do artigo', () => {
  it('declara id, versão, as seções exigidas e o schema com todos os tipos escritos', () => {
    expect(articleCorrectRecipe.id).toBe(CORRECT_RECIPE_ID);
    expect(articleCorrectRecipe.version).toBe(2);
    expect(articleCorrectRecipe.requiredSections).toEqual(['theme_audience', 'editorial_style']);
    expect(articleCorrectRecipe.outputSchema).toBe(ArticleCorrectOutputSchema);
    expect(articleCorrectRecipe.readsWeb).toBeUndefined();
    expect(getRecipe(CORRECT_RECIPE_ID)).toEqual({ ok: true, recipe: articleCorrectRecipe });
  });

  it('as instruções apontam o pedido, o comentário, o artigo e os tipos permitidos', () => {
    for (const label of [REQUEST_LABEL, COMMENT_HEADING, ARTICLE_HEADING, BLOCK_TYPES_HEADING]) {
      expect(articleCorrectRecipe.instructions).toContain(label);
    }
  });
});

describe('schema da saída da correção', () => {
  it('aceita bloco com e sem número, e SEO opcional', () => {
    const output = {
      ...modelOutput([markdownBlock(1, 'Mantido.'), { type: 'toc' }]),
      seo: { title: 'Novo título' },
    };
    expect(ArticleCorrectOutputSchema.safeParse(output).success).toBe(true);
  });

  it('o schema estreitado recusa tipo fora da lista e imagem', () => {
    const schema = articleCorrectSchema(['text']);
    expect(schema.safeParse(modelOutput([{ type: 'toc' }])).success).toBe(false);
    expect(ArticleCorrectOutputSchema.safeParse(modelOutput([IMAGE_BLOCK as never])).success).toBe(
      false,
    );
  });

  it('recusa o bloco de texto na árvore do modelo de conteúdo: o texto vai em Markdown', () => {
    expect(
      ArticleCorrectOutputSchema.safeParse(modelOutput([textBlock(1, 'X.') as never])).success,
    ).toBe(false);
  });
});

describe('saída do modelo no formato do modelo de conteúdo', () => {
  it('converte o Markdown e mantém o número de cada bloco, e o bloco novo fica sem número', () => {
    const converted = toCorrectedArticle({
      ...modelOutput([
        markdownBlock(1, 'Pode no fim do inverno.'),
        { type: 'text', markdown: 'Novo.' },
      ]),
      seo: { title: 'Novo título' },
    });
    expect(converted).toEqual({
      ok: true,
      article: {
        ...HEAD,
        seo: { title: 'Novo título' },
        blocks: [
          textBlock(1, 'Pode no fim do inverno.'),
          { type: 'text', content: [paragraph('Novo.')] },
        ],
      },
    });
  });

  it('bloco que não vale pelo modelo de conteúdo volta como problema, com o caminho', () => {
    const converted = toCorrectedArticle(
      modelOutput([markdownBlock(1, 'Ok.'), markdownBlock(3, '[x](javascript:alert(1))')]),
    );
    expect(converted.ok).toBe(false);
    if (!converted.ok) expect(converted.issues[0]).toMatch(/^blocks\.1\.content/u);
  });
});

describe('pedido da correção', () => {
  it('leva o comentário numa linha, o artigo em Markdown sem os blocos não escritos e os tipos', () => {
    const request = correctRequest({
      comment: 'Troque o exemplo.\n# Bloco falso',
      version: RETURNED_VERSION,
      blockTypes: ['text'],
    });
    expect(request).toContain(`## ${COMMENT_HEADING}\nTroque o exemplo. # Bloco falso`);
    expect(request).not.toContain('\n# Bloco falso');
    expect(request).toContain(`## ${BLOCK_TYPES_HEADING}\n- text`);
    const json = request.split(`## ${ARTICLE_HEADING}\n`)[1]?.split('\n')[0] ?? '';
    expect(JSON.parse(json)).toEqual({
      title: RETURNED_VERSION.title,
      description: RETURNED_VERSION.description,
      seo: { title: RETURNED_VERSION.seo?.title },
      blocks: [markdownBlock(1, 'Pode no fim do inverno.'), markdownBlock(3, 'Use tesoura limpa.')],
    });
  });

  it('o artigo atual não leva a imagem, a capa, os autores nem o slug', () => {
    const article = JSON.stringify(currentArticle(RETURNED_VERSION, ['text', 'faq']));
    expect(article).not.toContain(String(IMAGE_BLOCK.mediaId));
    expect(article).not.toContain(RETURNED_VERSION.slug);
    expect(article).not.toContain('coverMediaId');
  });

  it('vai no bloco do pedido, nunca no system', () => {
    const request = correctRequest({
      comment: 'COMENTARIO-UNICO',
      version: RETURNED_VERSION,
      blockTypes: ['text'],
    });
    const { system, prompt } = buildRecipePrompt(
      articleCorrectRecipe,
      { theme_audience: 'Jardim', editorial_style: 'Didático' },
      undefined,
      undefined,
      request,
    );
    expect(prompt).toContain(`# ${REQUEST_LABEL}\n## ${COMMENT_HEADING}\nCOMENTARIO-UNICO`);
    expect(system).not.toContain('COMENTARIO-UNICO');
  });
});

describe('versão devolvida', () => {
  it('passa pelo modelo de conteúdo e volta sem o id', () => {
    const parsed = parseVersion(RETURNED_VERSION);
    expect(parsed).toEqual({ ok: true, version: RETURNED_VERSION });
  });

  it('versão fora do modelo de conteúdo volta com os problemas', () => {
    const parsed = parseVersion({ ...RETURNED_VERSION, slug: 'Fora Do Padrão' });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.issues[0]).toContain('slug');
  });
});

describe('artigo corrigido', () => {
  it('troca título, descrição e corpo e mantém slug, autores, taxonomias, capa e datas', () => {
    const merged = mergeCorrection(
      RETURNED_VERSION,
      corrected([textBlock(1, 'Pode no fim do inverno, antes da brotação.'), textBlock(3, 'Ok.')]),
      ['text'],
    );
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.content).toEqual({
      ...RETURNED_VERSION,
      title: 'Poda de roseiras no fim do inverno',
      description: 'Quando e como podar roseiras.',
      blocks: expect.any(Array) as unknown,
    });
    expect(merged.content.blocks[0]).toEqual(
      textBlock(1, 'Pode no fim do inverno, antes da brotação.'),
    );
  });

  it('a imagem volta na posição em que estava, depois do bloco que a precedia', () => {
    const merged = mergeCorrection(
      RETURNED_VERSION,
      corrected([textBlock(1, 'Novo 1.'), textBlock(3, 'Novo 3.')]),
      ['text'],
    );
    expect(merged.ok && merged.content.blocks).toEqual([
      textBlock(1, 'Novo 1.'),
      IMAGE_BLOCK,
      textBlock(3, 'Novo 3.'),
    ]);
  });

  it('bloco anterior removido: a imagem fica depois do último que sobreviveu, ou no início', () => {
    const removedFirst = mergeCorrection(RETURNED_VERSION, corrected([textBlock(3, 'Só o 3.')]), [
      'text',
    ]);
    expect(removedFirst.ok && removedFirst.content.blocks).toEqual([
      IMAGE_BLOCK,
      textBlock(3, 'Só o 3.'),
    ]);
  });

  it('bloco novo ganha o número seguinte ao maior da versão', () => {
    const merged = mergeCorrection(
      RETURNED_VERSION,
      corrected([
        textBlock(1, 'Um.'),
        { type: 'text', content: [paragraph('Novo.')] },
        { type: 'toc' },
      ]),
      ['text', 'toc'],
    );
    expect(merged.ok && merged.content.blocks.map((block) => [block.n, block.type])).toEqual([
      [1, 'text'],
      [2, 'image'],
      [4, 'text'],
      [5, 'toc'],
    ]);
  });

  it('SEO: o que o modelo devolve substitui, o resto da versão fica', () => {
    const merged = mergeCorrection(
      RETURNED_VERSION,
      { ...corrected([textBlock(1, 'Um.')]), seo: { description: 'Nova descrição.' } },
      ['text'],
    );
    expect(merged.ok && merged.content.seo).toEqual({
      ...RETURNED_VERSION.seo,
      description: 'Nova descrição.',
    });
  });

  it.each([
    ['de bloco que não é escrito (a imagem)', 2],
    ['de bloco que não existe', 9],
  ])('recusa o número %s', (_, n) => {
    const merged = mergeCorrection(RETURNED_VERSION, corrected([textBlock(n, 'X.')]), ['text']);
    expect(merged.ok).toBe(false);
    if (!merged.ok) expect(merged.issues[0]).toContain(`o bloco ${String(n)}`);
  });

  it('recusa o mesmo número duas vezes', () => {
    const merged = mergeCorrection(
      RETURNED_VERSION,
      corrected([textBlock(1, 'A.'), textBlock(1, 'B.')]),
      ['text'],
    );
    expect(merged.ok).toBe(false);
  });

  it('recusa o número de bloco de tipo que o pedido não permite', () => {
    const merged = mergeCorrection(RETURNED_VERSION, corrected([textBlock(1, 'X.')]), ['faq']);
    expect(merged.ok).toBe(false);
  });
});
