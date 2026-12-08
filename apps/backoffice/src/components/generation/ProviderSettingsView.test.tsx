// @vitest-environment happy-dom
import type { SettingsResponse } from '@orakel/generator-contract';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ProviderSettingsView } from './ProviderSettingsView.tsx';

// Tela do provedor de IA (workspace#200), só leitura: a configuração em vigor, a origem, quem
// alterou e quando, o modelo por tipo de texto e cada provedor como disponível ou sem chave. O
// cartão "Imagem" (workspace#205) mostra a escolha de imagem em vigor, com origem própria.

afterEach(cleanup);

const providers: SettingsResponse['providers'] = [
  {
    id: 'anthropic',
    available: true,
    models: [{ id: 'anthropic:claude-sonnet-5-5', price: null }],
  },
  { id: 'openai', available: false, models: [] },
  { id: 'openrouter', available: false, models: [] },
];

const saved: SettingsResponse = {
  current: {
    origin: 'saved',
    provider: 'anthropic',
    defaultModel: 'anthropic:claude-sonnet-5-5',
    recipeModels: { 'site-profile': 'anthropic:claude-haiku-5-5', 'article-write': 'anthropic:x' },
    image: { origin: 'installation', provider: 'fixture', model: 'fixture' },
    savedBy: 'admin@exemplo.com',
    savedAt: '2026-12-08T12:00:00.000Z',
  },
  providers,
  imageProviders: [
    { id: 'openrouter', available: false, models: [] },
    { id: 'google', available: false, models: [] },
  ],
};

const installation: SettingsResponse = {
  current: {
    origin: 'installation',
    provider: 'fixture',
    defaultModel: 'fixture',
    recipeModels: {},
    image: { origin: 'installation', provider: 'fixture', model: 'fixture' },
  },
  providers,
  imageProviders: [
    { id: 'openrouter', available: false, models: [] },
    { id: 'google', available: false, models: [] },
  ],
};

const field = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling;

describe('ProviderSettingsView', () => {
  it('configuração salva: provedor, modelo padrão, quem alterou e quando', () => {
    render(<ProviderSettingsView settings={saved} />);
    expect(field('Origem')?.textContent).toBe('Configuração salva');
    expect(field('Provedor')?.textContent).toBe('Anthropic');
    expect(field('Modelo padrão')?.textContent).toBe('anthropic:claude-sonnet-5-5');
    expect(field('Alterado por último')?.textContent).toBe(
      'admin@exemplo.com em 08/12/2026, 09:00 BRT',
    );
  });

  it('modelo por tipo de texto: o nome do tipo, ou o id da receita sem nome', () => {
    render(<ProviderSettingsView settings={saved} />);
    expect(field('Perfil do site')?.textContent).toBe('anthropic:claude-haiku-5-5');
    expect(field('article-write')?.textContent).toBe('anthropic:x');
    expect(screen.getByText('Os demais tipos de texto usam o modelo padrão.')).toBeTruthy();
  });

  it('configuração da instalação: marcada, sem quem alterou', () => {
    render(<ProviderSettingsView settings={installation} />);
    expect(field('Origem')?.textContent).toBe('Configuração da instalação');
    expect(field('Provedor')?.textContent).toBe('Simulado (fixture)');
    expect(screen.queryByText('Alterado por último')).toBeNull();
    expect(screen.getByText('Todos os tipos de texto usam o modelo padrão.')).toBeTruthy();
  });

  it('cada provedor como disponível ou sem chave', () => {
    render(<ProviderSettingsView settings={saved} />);
    const items = within(screen.getByRole('list', { name: 'Provedores' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'AnthropicDisponível',
      'OpenAISem chave',
      'OpenRouterSem chave',
    ]);
  });

  it('imagem da instalação: marcada como tal, mesmo com a configuração de texto salva', () => {
    render(<ProviderSettingsView settings={saved} />);
    expect(field('Origem')?.textContent).toBe('Configuração salva');
    expect(field('Origem da imagem')?.textContent).toBe('Configuração da instalação');
    expect(field('Provedor de imagem')?.textContent).toBe('Simulado (fixture)');
    expect(field('Modelo de imagem')?.textContent).toBe('fixture');
    expect(screen.getByText(/Ninguém salvou uma escolha de imagem ainda/)).toBeTruthy();
  });

  it('imagem salva: o provedor e o modelo escolhidos, ao lado de quem alterou e quando', () => {
    const model = 'openrouter:black-forest-labs/flux-3-1-image';
    const settings: SettingsResponse = {
      ...saved,
      current: {
        origin: 'saved',
        provider: 'anthropic',
        defaultModel: 'anthropic:claude-sonnet-5-5',
        recipeModels: {},
        image: { origin: 'saved', provider: 'openrouter', model },
        savedBy: 'admin@exemplo.com',
        savedAt: '2026-12-08T12:00:00.000Z',
      },
    };
    render(<ProviderSettingsView settings={settings} />);
    expect(field('Origem da imagem')?.textContent).toBe('Configuração salva');
    expect(field('Provedor de imagem')?.textContent).toBe('OpenRouter');
    expect(field('Modelo de imagem')?.textContent).toBe(model);
    expect(screen.queryByText(/Ninguém salvou uma escolha de imagem ainda/)).toBeNull();
    expect(field('Alterado por último')?.textContent).toContain('admin@exemplo.com em 08/12/2026');
  });

  it('cada provedor de imagem como disponível ou sem chave', () => {
    render(
      <ProviderSettingsView
        settings={{
          ...saved,
          imageProviders: [
            { id: 'openrouter', available: true, models: [] },
            { id: 'google', available: false, models: [] },
          ],
        }}
      />,
    );
    const list = screen.getByRole('list', { name: 'Provedores de imagem' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['OpenRouterDisponível', 'GoogleSem chave']);
  });
});
