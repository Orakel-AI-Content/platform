// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ReviewSources } from './ReviewSources.tsx';

// Fontes do artigo na revisão (#1177): título e endereço de cada fonte, o endereço como link em
// nova aba só quando é http(s), o aviso sem fontes e o de fontes indisponíveis.

afterEach(cleanup);

const block = () => screen.getByRole('region', { name: 'Fontes' });

describe('fontes do artigo na revisão', () => {
  it('lista cada fonte com título e endereço, na ordem do motor', () => {
    render(
      <ReviewSources
        sources={{
          state: 'sources',
          sources: [
            { title: 'Guia de Lisboa', url: 'https://exemplo.com/lisboa' },
            { title: 'Clima em Portugal', url: 'http://exemplo.org/clima' },
          ],
        }}
      />,
    );

    const items = within(screen.getByRole('list', { name: 'Fontes consultadas' })).getAllByRole(
      'listitem',
    );
    expect(items.map((item) => item.textContent)).toEqual([
      'Guia de Lisboahttps://exemplo.com/lisboa (abre em nova aba)',
      'Clima em Portugalhttp://exemplo.org/clima (abre em nova aba)',
    ]);
  });

  it('o endereço é um link que abre em nova aba, com rel="noopener noreferrer"', () => {
    const url = 'https://exemplo.com/lisboa';
    render(<ReviewSources sources={{ state: 'sources', sources: [{ title: 'Guia', url }] }} />);

    const link = within(block()).getByRole('link', { name: `${url} (abre em nova aba)` });
    expect(link.getAttribute('href')).toBe(url);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it.each(['javascript:alert(1)', 'data:text/html,oi', 'exemplo.com/sem-protocolo'])(
    'endereço fora de http(s) (%s) aparece como texto, sem link',
    (url) => {
      render(<ReviewSources sources={{ state: 'sources', sources: [{ title: 'Guia', url }] }} />);
      expect(within(block()).queryByRole('link')).toBeNull();
      expect(within(block()).getByText(url)).toBeTruthy();
    },
  );

  it('sem fontes no motor: diz que não há fontes registradas', () => {
    render(<ReviewSources sources={{ state: 'none' }} />);
    expect(within(block()).getByText(/Não há fontes registradas/)).toBeTruthy();
    expect(within(block()).queryByRole('list')).toBeNull();
  });

  it('motor fora do ar ou não configurado: avisa que as fontes estão indisponíveis', () => {
    render(<ReviewSources sources={{ state: 'unavailable' }} />);
    expect(within(block()).getByText(/Fontes indisponíveis/)).toBeTruthy();
    expect(within(block()).queryByRole('list')).toBeNull();
  });
});
