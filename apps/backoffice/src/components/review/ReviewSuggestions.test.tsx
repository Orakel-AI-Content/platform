// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ReviewSuggestions } from './ReviewSuggestions.tsx';

// Categorias e tags sugeridas na revisão (#1178): a lista com nome e tipo, o botão por sugestão
// só com a ação, a recusa no Alert, o aviso de vazio e o de motor indisponível.

afterEach(cleanup);

const block = () => screen.getByRole('region', { name: 'Categorias e tags sugeridas' });
const suggestions = [
  { kind: 'category' as const, name: 'Receitas rápidas' },
  { kind: 'tag' as const, name: 'Café' },
];

describe('sugestões de taxonomia na revisão', () => {
  it('lista cada sugestão com nome e tipo, e um botão para aceitar cada uma', () => {
    render(
      <ReviewSuggestions suggestions={{ state: 'suggestions', suggestions }} accept={vi.fn()} />,
    );

    const items = within(within(block()).getByRole('list', { name: 'Sugestões' })).getAllByRole(
      'listitem',
    );
    expect(items.map((item) => item.textContent)).toEqual([
      'Receitas rápidasCategoriaAceitar',
      'CaféTagAceitar',
    ]);
    expect(
      within(block()).getByRole('button', { name: 'Aceitar categoria “Receitas rápidas”' }),
    ).toBeTruthy();
    expect(within(block()).getByRole('button', { name: 'Aceitar tag “Café”' })).toBeTruthy();
  });

  it('aceitar chama a ação com a sugestão da linha', async () => {
    const accept = vi.fn().mockResolvedValue({ ok: true, message: 'Tag “Café” aplicada.' });
    render(
      <ReviewSuggestions suggestions={{ state: 'suggestions', suggestions }} accept={accept} />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Aceitar tag “Café”' }));

    expect(accept).toHaveBeenCalledWith({ kind: 'tag', name: 'Café' });
    await waitFor(() => expect(screen.queryByRole('button', { busy: true })).toBeNull());
    expect(within(screen.getByRole('alert')).queryByText(/./)).toBeNull();
  });

  it('a recusa da ação aparece no Alert do bloco', async () => {
    const accept = vi.fn().mockResolvedValue({ ok: false, message: 'Sem permissão.' });
    render(
      <ReviewSuggestions suggestions={{ state: 'suggestions', suggestions }} accept={accept} />,
    );

    await userEvent.click(
      screen.getByRole('button', { name: 'Aceitar categoria “Receitas rápidas”' }),
    );

    expect(await within(screen.getByRole('alert')).findByText('Sem permissão.')).toBeTruthy();
  });

  it('sem a ação (sem permissão de corrigir), lista sem botão nenhum', () => {
    render(<ReviewSuggestions suggestions={{ state: 'suggestions', suggestions }} />);

    expect(within(block()).getAllByRole('listitem')).toHaveLength(2);
    expect(within(block()).queryByRole('button')).toBeNull();
  });

  it('sem sugestões, diz que não há nenhuma e não mostra botão', () => {
    render(
      <ReviewSuggestions
        suggestions={{ state: 'suggestions', suggestions: [] }}
        accept={vi.fn()}
      />,
    );

    expect(within(block()).getByText(/Não há categoria nem tag sugerida/)).toBeTruthy();
    expect(within(block()).queryByRole('button')).toBeNull();
  });

  it('motor indisponível: avisa, sem lista nem botão', () => {
    render(<ReviewSuggestions suggestions={{ state: 'unavailable' }} accept={vi.fn()} />);

    expect(within(block()).getByText(/Sugestões indisponíveis/)).toBeTruthy();
    expect(within(block()).queryByRole('list')).toBeNull();
    expect(within(block()).queryByRole('button')).toBeNull();
  });
});
