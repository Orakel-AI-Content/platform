// Versão devolvida de exemplo para os testes da correção (platform#1188): dois blocos de texto
// com uma imagem entre eles, autor, taxonomia, capa e SEO, como o Backoffice a guarda (sem o id).
import type { ArticleVersion } from '../recipes/article-correct.ts';

export function paragraph(text: string) {
  return { type: 'paragraph' as const, children: [{ type: 'text' as const, text }] };
}

export function textBlock(n: number, text: string) {
  return { n, type: 'text' as const, content: [paragraph(text)] };
}

export const IMAGE_BLOCK = { n: 2, type: 'image' as const, mediaId: 40, alt: 'Roseira podada' };

export const RETURNED_VERSION: ArticleVersion = {
  kind: 'article',
  slug: 'poda-de-roseiras',
  title: 'Poda de roseiras',
  description: 'Como podar roseiras no inverno.',
  authorIds: [3],
  taxonomyIds: [8, 9],
  coverMediaId: 41,
  coverAlt: 'Roseira em flor',
  publishedAt: '2026-11-30T12:00:00.000Z',
  seo: { title: 'Poda de roseiras no inverno', canonical: 'https://jardim.invalid/poda' },
  blocks: [
    textBlock(1, 'Pode no fim do inverno.'),
    IMAGE_BLOCK,
    textBlock(3, 'Use tesoura limpa.'),
  ],
};
