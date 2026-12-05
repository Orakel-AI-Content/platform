import { SlugSchema } from '@orakel/content-model/v1';
import { describe, expect, it } from 'vitest';

import {
  ContentEditorSchema,
  ContentMetaSchema,
  savedFormValues,
  slugFromTitle,
} from './contentEditorValues.ts';

// Reiniciar o editor com a versão salva (#110): os vazios do envio ficam, o resto vem do
// servidor.

describe('savedFormValues', () => {
  it('devolve os campos vazios que a versão salva não traz, inclusive aninhados', () => {
    const sent = {
      title: 'Guia',
      description: '',
      seo: { title: '', description: 'SEO', canonical: '' },
      authorIds: [],
    };
    const saved = { title: 'Guia', seo: { description: 'SEO' } };

    expect(savedFormValues(saved, sent)).toEqual({
      title: 'Guia',
      description: '',
      seo: { title: '', description: 'SEO', canonical: '' },
      authorIds: [],
    });
  });

  it('campo sem valor (a capa sem mídia) mantém a chave', () => {
    const result = savedFormValues({ title: 'Guia' }, { title: 'Guia', coverMediaId: undefined });

    expect(Object.keys(result as object)).toEqual(['title', 'coverMediaId']);
  });

  it('o SEO todo em branco, que a versão salva não traz, volta inteiro', () => {
    const sent = { title: 'Guia', seo: { title: '', description: '', canonical: '' } };

    expect(savedFormValues({ title: 'Guia' }, sent)).toEqual(sent);
  });

  it('o bloco novo fica com o n do servidor e sem o new', () => {
    const sent = {
      blocks: [
        { n: 1, type: 'quote', content: [], attribution: '' },
        { new: true, type: 'toc', title: 'Novo' },
      ],
    };
    const saved = {
      blocks: [
        { n: 1, type: 'quote', content: [] },
        { n: 4, type: 'toc', title: 'Novo' },
      ],
    };

    expect(savedFormValues(saved, sent)).toEqual({
      blocks: [
        { n: 1, type: 'quote', content: [], attribution: '' },
        { n: 4, type: 'toc', title: 'Novo' },
      ],
    });
  });

  it('valor preenchido no envio e ausente na versão salva não volta', () => {
    expect(savedFormValues({ title: 'A' }, { title: 'A', description: 'texto' })).toEqual({
      title: 'A',
    });
  });

  it('listas de tamanhos diferentes ficam como a versão salva', () => {
    expect(savedFormValues({ blocks: [{ n: 1 }] }, { blocks: [{ n: 1 }, { n: 2 }] })).toEqual({
      blocks: [{ n: 1 }],
    });
  });
});

describe('slugFromTitle (#590)', () => {
  it.each([
    ['Como começar uma horta', 'como-comecar-uma-horta'],
    ['ÁGUA E SOL', 'agua-e-sol'],
    ['  Horta: 10 dicas, já!  ', 'horta-10-dicas-ja'],
    ['Pão--de--ló', 'pao-de-lo'],
    ['', ''],
  ])('%j vira %j', (title, slug) => {
    expect(slugFromTitle(title)).toBe(slug);
  });

  it('o resultado não vazio passa no SlugSchema', () => {
    for (const title of ['Como começar uma horta', ' Ação & Reação ', 'Ç ã õ ü ñ']) {
      expect(SlugSchema.safeParse(slugFromTitle(title)).success).toBe(true);
    }
  });
});

describe('ContentMetaSchema (#590)', () => {
  it('o título vem antes do slug', () => {
    const keys = Object.keys(ContentMetaSchema.shape);
    expect(keys.indexOf('title')).toBeLessThan(keys.indexOf('slug'));
    expect(keys).not.toContain('id');
    expect(keys).not.toContain('blocks');
  });

  it('tem as chaves dos metadados do editor, com o texto alternativo logo depois da capa', () => {
    expect(Object.keys(ContentMetaSchema.shape)).toEqual([
      'kind',
      'title',
      'slug',
      'description',
      'authorIds',
      'taxonomyIds',
      'coverMediaId',
      'coverAlt',
      'publishedAt',
      'updatedAt',
      'seo',
    ]);
  });
});

// Texto alternativo da capa (#1193): vai com a capa; sem ela, o envio o descarta.
describe('ContentEditorSchema, texto alternativo da capa', () => {
  const form = (meta: Record<string, unknown>) => ({
    kind: 'article',
    title: 'Título',
    slug: 'titulo',
    description: '',
    authorIds: [],
    taxonomyIds: [],
    publishedAt: '2026-12-05T12:00:00-03:00',
    blocks: [{ type: 'toc', title: 'Sumário', new: true }],
    ...meta,
  });
  const parse = (meta: Record<string, unknown>) => ContentEditorSchema.parse(form(meta));

  it('com capa, o texto vai no envio', () => {
    expect(parse({ coverMediaId: 7, coverAlt: 'Mesa posta' })).toMatchObject({
      coverMediaId: 7,
      coverAlt: 'Mesa posta',
    });
  });

  it('com capa e sem texto, o envio é aceito sem o campo', () => {
    const value = parse({ coverMediaId: 7, coverAlt: '' });
    expect(value.coverMediaId).toBe(7);
    expect(value.coverAlt).toBeUndefined();
  });

  it('sem capa, o texto preenchido é descartado', () => {
    const value = parse({ coverMediaId: undefined, coverAlt: 'Mesa posta' });
    expect(value.coverAlt).toBeUndefined();
    expect(value.coverMediaId).toBeUndefined();
  });
});
