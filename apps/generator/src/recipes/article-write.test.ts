import { BlockSchema } from '@orakel/content-model/v1';
import { WRITE_RECIPE_ID } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ArticleWriteOutputSchema,
  BLOCK_TYPES_HEADING,
  OUTLINE_HEADING,
  SOURCES_HEADING,
  articleWriteRecipe,
  articleWriteSchema,
  blockLinks,
  linksOutsideSources,
  normalizeUrl,
  toModelBlock,
  toWrittenBlocks,
  writeRequest,
  writtenBlockTypes,
  type ModelBlock,
  type WrittenBlock,
} from './article-write.ts';
import {
  REFERENCES_LABEL,
  REQUEST_LABEL,
  SOURCES_FACTS_RULE,
  buildRecipePrompt,
} from './prompt.ts';
import { getRecipe } from './registry.ts';

const link = (href: string) => ({
  type: 'link' as const,
  href,
  children: [{ type: 'text' as const, text: 'fonte' }],
});

const text: WrittenBlock = {
  type: 'text',
  content: [
    { type: 'heading', level: 2, children: [{ type: 'text', text: 'Quando podar' }] },
    {
      type: 'paragraph',
      children: [{ type: 'text', text: 'No fim do inverno, ' }, link('https://a.invalid/poda')],
    },
    { type: 'list', ordered: false, items: [[link('https://b.invalid/lista')]] },
  ],
};
const quote: WrittenBlock = {
  type: 'quote',
  content: [{ type: 'text', text: 'Pode-se podar' }, link('https://c.invalid/citacao')],
  attribution: 'Especialista',
  sourceUrl: 'https://d.invalid/origem',
};
const faq: WrittenBlock = {
  type: 'faq',
  items: [{ question: 'Quando?', answer: [link('https://e.invalid/resposta')] }],
};
const toc: WrittenBlock = { type: 'toc' };

describe('receita de escrita do artigo', () => {
  it('declara id, versão, as seções exigidas e os fatos das fontes, sem ler a web', () => {
    expect(articleWriteRecipe.id).toBe(WRITE_RECIPE_ID);
    expect(articleWriteRecipe.version).toBe(2);
    expect(articleWriteRecipe.requiredSections).toEqual(['theme_audience', 'editorial_style']);
    expect(articleWriteRecipe.outputSchema).toBe(ArticleWriteOutputSchema);
    expect(articleWriteRecipe.factsFromSources).toBe(true);
    expect(articleWriteRecipe.readsWeb).toBeUndefined();
  });

  it('manda seguir o roteiro, os anexos, os tipos permitidos e linkar só as fontes', () => {
    const { instructions } = articleWriteRecipe;
    for (const label of [
      REQUEST_LABEL,
      OUTLINE_HEADING,
      REFERENCES_LABEL,
      BLOCK_TYPES_HEADING,
      SOURCES_HEADING,
    ]) {
      expect(instructions).toContain(`"${label}"`);
    }
  });

  it('leva ao system a regra dos fatos ampliada', () => {
    const { system } = buildRecipePrompt(articleWriteRecipe, {
      theme_audience: 'T',
      editorial_style: 'E',
    });
    expect(system).toContain(SOURCES_FACTS_RULE);
  });

  it('está no registro', () => {
    expect(getRecipe(WRITE_RECIPE_ID)).toEqual({ ok: true, recipe: articleWriteRecipe });
  });
});

describe('tipos de bloco escritos', () => {
  it('são os do pedido que o motor escreve, na ordem do pedido e sem repetição', () => {
    expect(writtenBlockTypes(['image', 'faq', 'text', 'faq', 'video'])).toEqual(['faq', 'text']);
  });

  it('sem lista ou só com tipos que o motor não escreve, não sobra nenhum', () => {
    expect(writtenBlockTypes(undefined)).toEqual([]);
    expect(writtenBlockTypes(['image'])).toEqual([]);
  });
});

/** Os mesmos quatro blocos, como o modelo os escreve. */
const modelText: ModelBlock = {
  type: 'text',
  markdown:
    '## Quando podar\n\nNo fim do inverno, [fonte](https://a.invalid/poda)\n\n- [fonte](https://b.invalid/lista)',
};
const modelQuote: ModelBlock = {
  type: 'quote',
  text: 'Pode-se podar[fonte](https://c.invalid/citacao)',
  attribution: 'Especialista',
  sourceUrl: 'https://d.invalid/origem',
};
const modelFaq: ModelBlock = {
  type: 'faq',
  items: [{ question: 'Quando?', answer: '[fonte](https://e.invalid/resposta)' }],
};
const modelToc: ModelBlock = { type: 'toc' };

describe('schema da saída', () => {
  const output = {
    title: ' Poda ',
    description: ' Como podar. ',
    blocks: [modelText, modelQuote, modelFaq, modelToc],
  };

  it('aceita os quatro tipos, com o texto rico em Markdown', () => {
    const parsed = ArticleWriteOutputSchema.parse(output);
    expect(parsed.title).toBe('Poda');
    expect(parsed.blocks).toEqual([modelText, modelQuote, modelFaq, modelToc]);
  });

  it('estreitado a uma lista sem perguntas frequentes, recusa o bloco faq', () => {
    const schema = articleWriteSchema(['text', 'quote']);
    expect(schema.safeParse({ ...output, blocks: [modelText, modelQuote] }).success).toBe(true);
    expect(schema.safeParse({ ...output, blocks: [modelText, modelFaq] }).success).toBe(false);
  });

  it('recusa bloco de imagem, bloco na árvore do texto rico, corpo vazio e título vazio', () => {
    const image = { type: 'image', mediaId: 1, alt: 'Foto' };
    expect(ArticleWriteOutputSchema.safeParse({ ...output, blocks: [image] }).success).toBe(false);
    expect(ArticleWriteOutputSchema.safeParse({ ...output, blocks: [text] }).success).toBe(false);
    expect(ArticleWriteOutputSchema.safeParse({ ...output, blocks: [] }).success).toBe(false);
    expect(ArticleWriteOutputSchema.safeParse({ ...output, title: '  ' }).success).toBe(false);
  });

  it('o JSON Schema enviado ao provedor tem uma união só, a dos blocos', () => {
    const json = JSON.stringify(z.toJSONSchema(ArticleWriteOutputSchema, { io: 'input' }));
    expect(json.match(/"(oneOf|anyOf)"/gu)).toHaveLength(1);
  });
});

describe('blocos do modelo no formato do modelo de conteúdo', () => {
  it('converte os quatro tipos, e cada bloco, com o número, vale pelo modelo de conteúdo', () => {
    const converted = toWrittenBlocks([modelText, modelQuote, modelFaq, modelToc]);
    expect(converted).toEqual({ ok: true, blocks: [text, quote, faq, toc] });
    if (!converted.ok) return;
    for (const [index, block] of converted.blocks.entries()) {
      expect(BlockSchema.safeParse({ n: index + 1, ...block }).success).toBe(true);
    }
  });

  it('a volta ao Markdown e a conversão de novo dão os mesmos blocos', () => {
    const blocks = [text, quote, faq, toc];
    expect(toWrittenBlocks(blocks.map(toModelBlock))).toEqual({ ok: true, blocks });
  });

  it('texto que fica vazio e link com endereço inválido voltam como problemas', () => {
    const converted = toWrittenBlocks([
      { type: 'text', markdown: '##' },
      { type: 'faq', items: [{ question: 'P?', answer: '[x](javascript:alert(1))' }] },
    ]);
    expect(converted.ok).toBe(false);
    if (converted.ok) return;
    expect(converted.issues[0]).toMatch(/^blocks\.0\.content: /u);
    expect(converted.issues[1]).toMatch(/^blocks\.1\.items\.0\.answer\.0\.href: /u);
  });
});

describe('links do corpo', () => {
  it('reúne os links do texto, da citação, da origem da citação e das respostas', () => {
    expect(blockLinks([text, quote, faq, toc])).toEqual([
      'https://a.invalid/poda',
      'https://b.invalid/lista',
      'https://c.invalid/citacao',
      'https://d.invalid/origem',
      'https://e.invalid/resposta',
    ]);
  });

  it('fora das fontes fica o que não está nelas, comparando o endereço normalizado', () => {
    const sources = [
      { url: 'HTTPS://A.invalid/poda' },
      { url: 'https://b.invalid/lista' },
      { url: 'https://c.invalid/citacao' },
      { url: 'https://d.invalid/origem' },
    ];
    expect(linksOutsideSources([text, quote, faq], sources)).toEqual([
      'https://e.invalid/resposta',
    ]);
  });

  it('caminho do site não é fonte e fica de fora', () => {
    const internal: WrittenBlock = {
      type: 'text',
      content: [{ type: 'paragraph', children: [link('/outro-artigo')] }],
    };
    expect(linksOutsideSources([internal], [{ url: 'https://a.invalid/poda' }])).toEqual([
      '/outro-artigo',
    ]);
    expect(normalizeUrl('/outro-artigo')).toBe('/outro-artigo');
  });
});

describe('pedido da escrita', () => {
  it('leva a pauta, o roteiro, as fontes e os tipos, cada item numa linha', () => {
    const request = writeRequest({
      brief: 'Como podar\nroseiras',
      outline: {
        angle: 'Poda sem medo.',
        sections: [{ heading: 'Quando', points: ['Fim do\n# inverno'] }],
      },
      sources: [{ url: 'https://a.invalid/poda', title: 'Poda\n# falso' }],
      blockTypes: ['text', 'faq'],
    });
    expect(request).toContain('Pauta: Como podar roseiras');
    expect(request).toContain(`## ${OUTLINE_HEADING}\nÂngulo: Poda sem medo.`);
    expect(request).toContain('- Quando\n  - Fim do # inverno');
    expect(request).toContain(`## ${SOURCES_HEADING}\n- https://a.invalid/poda — Poda # falso`);
    expect(request).toContain(`## ${BLOCK_TYPES_HEADING}\n- text\n- faq`);
    expect(request).not.toMatch(/^# /mu);
  });
});
