import { InlinesSchema, RichTextSchema, type RichText } from '@orakel/content-model/v1';
import { describe, expect, it } from 'vitest';
import {
  inlinesToMarkdown,
  markdownToInlines,
  markdownToRichText,
  richTextToMarkdown,
} from './rich-markdown.ts';

const t = (text: string, ...marks: ('bold' | 'italic' | 'code')[]) =>
  marks.length === 0 ? { type: 'text' as const, text } : { type: 'text' as const, text, marks };

describe('trechos de uma linha', () => {
  it('lê negrito, itálico, código e a combinação de negrito com itálico', () => {
    expect(markdownToInlines('a **b** *c* `d` ***e***')).toEqual([
      t('a '),
      t('b', 'bold'),
      t(' '),
      t('c', 'italic'),
      t(' '),
      t('d', 'code'),
      t(' '),
      t('e', 'bold', 'italic'),
    ]);
  });

  it('lê o link com marcas no rótulo e parênteses no endereço', () => {
    expect(markdownToInlines('veja [o **guia**](https://a.invalid/x_(y)).')).toEqual([
      t('veja '),
      {
        type: 'link',
        href: 'https://a.invalid/x_(y)',
        children: [t('o '), t('guia', 'bold')],
      },
      t('.'),
    ]);
  });

  it('delimitador sem par, link incompleto e HTML ficam como texto', () => {
    expect(markdownToInlines('2 * 3 **x [a](b c) [d] <b>e</b>')).toEqual([
      t('2 * 3 **x [a](b c) [d] <b>e</b>'),
    ]);
  });

  it('a barra invertida escapa a marcação', () => {
    expect(markdownToInlines('\\*não\\* e \\[x\\](y)')).toEqual([t('*não* e [x](y)')]);
  });

  it('link não entra em rótulo de link, e quebra de linha vira espaço', () => {
    expect(markdownToInlines('[a [b](c)](d)\nfim')).toEqual([
      t('[a '),
      { type: 'link', href: 'c', children: [t('b')] },
      t('](d) fim'),
    ]);
  });

  it('vazio sai sem trecho', () => {
    expect(markdownToInlines('  \n ')).toEqual([]);
  });
});

describe('texto rico', () => {
  it('lê intertítulos, parágrafos de várias linhas e listas', () => {
    const markdown = [
      '# Nível 1 vira 2',
      '## Seção',
      'Linha um',
      'linha dois.',
      '',
      '### Sub',
      '- item *a*',
      '  continua',
      '* item b',
      '1. primeiro',
      '2) segundo',
      '',
      '#### Fundo vira 3',
    ].join('\r\n');
    expect(markdownToRichText(markdown)).toEqual([
      { type: 'heading', level: 2, children: [t('Nível 1 vira 2')] },
      { type: 'heading', level: 2, children: [t('Seção')] },
      { type: 'paragraph', children: [t('Linha um linha dois.')] },
      { type: 'heading', level: 3, children: [t('Sub')] },
      {
        type: 'list',
        ordered: false,
        items: [[t('item '), t('a', 'italic'), t(' continua')], [t('item b')]],
      },
      { type: 'list', ordered: true, items: [[t('primeiro')], [t('segundo')]] },
      { type: 'heading', level: 3, children: [t('Fundo vira 3')] },
    ]);
  });

  it('nó sem texto é descartado', () => {
    expect(markdownToRichText('##\n\n-  \n\n')).toEqual([]);
  });

  it('o resultado vale pelo schema do texto rico', () => {
    const content = markdownToRichText('## A\n\nTexto com [link](https://a.invalid).\n\n- um');
    expect(RichTextSchema.safeParse(content).success).toBe(true);
  });
});

describe('volta ao Markdown', () => {
  const content: RichText = [
    { type: 'heading', level: 2, children: [t('Seção '), t('um', 'code')] },
    {
      type: 'paragraph',
      children: [
        t('# não é título, * nem [isto](x) '),
        t('negrito', 'bold'),
        t(' e '),
        t('tudo', 'bold', 'italic', 'code'),
        t(' '),
        { type: 'link', href: 'https://a.invalid/b c', children: [t('fonte', 'italic')] },
      ],
    },
    { type: 'paragraph', children: [t('- não é item')] },
    { type: 'paragraph', children: [t('1. nem este')] },
    { type: 'heading', level: 3, children: [t('Sub')] },
    { type: 'list', ordered: true, items: [[t('a')], [t('b', 'italic')]] },
    { type: 'list', ordered: false, items: [[t('c')]] },
  ];

  it('ida e volta dá o mesmo texto rico, com o espaço do endereço codificado', () => {
    const back = markdownToRichText(richTextToMarkdown(content));
    const paragraph = content[1];
    expect(back).toEqual([
      content[0],
      paragraph?.type === 'paragraph' && {
        ...paragraph,
        children: paragraph.children.map((inline) =>
          inline.type === 'link' ? { ...inline, href: 'https://a.invalid/b%20c' } : inline,
        ),
      },
      ...content.slice(2),
    ]);
  });

  it('código com crase vai como texto, sem perder as outras marcas', () => {
    const inlines = [t('a`b', 'code', 'bold')];
    expect(markdownToInlines(inlinesToMarkdown(inlines))).toEqual([t('a`b', 'bold')]);
    expect(InlinesSchema.safeParse(inlines).success).toBe(true);
  });
});
