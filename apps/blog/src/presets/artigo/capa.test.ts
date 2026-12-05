// Texto alternativo da capa nos presets de artigo: com `coverAlt`, a capa sai descrita;
// sem o campo, continua decorativa (alt=""). Render pelo container do Astro.
import type { Content } from '@orakel/content-model/v1';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, it } from 'vitest';

import type { SiteData } from '../../data/site-source.ts';
import { fixtureSite } from '../../test-support.ts';
import Padrao from './Padrao.astro';
import Revista from './Revista.astro';

let container: AstroContainer;
let site: SiteData;
let article: Content;

beforeAll(async () => {
  container = await AstroContainer.create();
  site = await fixtureSite('exemplo-a');
  const withCover = site.contents.find((content) => content.coverMediaId !== undefined);
  if (!withCover) throw new Error('a fixture não tem artigo com capa');
  article = withCover;
});

/**
 * `alt` do <img> da capa (o primeiro <picture class="cover">). O Astro escreve `alt=""` como
 * `alt` sem valor, que o HTML lê como string vazia; atributo ausente devolve undefined.
 */
async function coverAlt(preset: typeof Padrao, content: Content): Promise<string | undefined> {
  const html = await container.renderToString(preset, {
    props: {
      ctx: { site, path: `/${content.slug}/`, base: '', preview: false },
      model: { type: 'content', content },
    },
  });
  const cover = /<picture class="cover"[^>]*>[\s\S]*?<img\b([^>]*)>/.exec(html);
  if (!cover) throw new Error('capa não renderizada');
  const alt = /\salt(?:="([^"]*)")?(?=[\s>]|$)/.exec(cover[1] ?? '');
  return alt ? (alt[1] ?? '') : undefined;
}

describe.each([
  ['Padrao', Padrao],
  ['Revista', Revista],
])('capa do preset %s', (_, preset) => {
  it('usa o texto alternativo do conteúdo', async () => {
    const content = { ...article, coverAlt: 'Mesa com cadernos e café' };
    expect(await coverAlt(preset, content)).toBe('Mesa com cadernos e café');
  });

  it('sem o campo, a capa continua decorativa', async () => {
    const content: Content = { ...article };
    delete content.coverAlt;
    expect(await coverAlt(preset, content)).toBe('');
  });
});
