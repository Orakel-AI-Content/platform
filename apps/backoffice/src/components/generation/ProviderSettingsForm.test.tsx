// @vitest-environment happy-dom
import type { SettingsResponse } from '@orakel/generator-contract';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ActionResult } from '@/components/shared/actionResult.ts';
import { toast, ToastProvider } from '@/components/ui/toast';
import { providerFormOptions } from '@/domain/generation/provider-settings.ts';
import { fieldLabel } from '@/test/fieldLabel.ts';

import {
  ProviderSettingsForm,
  UNKNOWN_COST_WARNING,
  imagePriceText,
  priceText,
} from './ProviderSettingsForm.tsx';

// Formulário do provedor de IA (workspace#200): listas fechadas que vêm do motor, provedor sem
// chave desabilitado, modelos do provedor escolhido, preço ou aviso de custo desconhecido,
// "Testar" com a escolha ainda não salva e "Salvar" sem as receitas deixadas sem modelo. O grupo
// "Imagem" (workspace#205) tem provedor e modelo próprios, opcionais como par.

// A mensagem de erro do FormItem anima com o motion, que o happy-dom cancela no `cleanup`.
beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
});

afterEach(async () => {
  act(() => toast.removeAll());
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  cleanup();
});

const SONNET = 'anthropic:claude-sonnet-5-5';
const OPUS = 'anthropic:claude-opus-5-5';
const GPT = 'openai:gpt-x';

const providers: SettingsResponse['providers'] = [
  {
    id: 'anthropic',
    available: true,
    models: [
      { id: SONNET, price: { inputUsdPerMillion: 3, outputUsdPerMillion: 15 } },
      { id: OPUS, price: null },
    ],
  },
  { id: 'openai', available: true, models: [{ id: GPT, price: null }] },
  { id: 'openrouter', available: false, models: [] },
];

const saved: SettingsResponse = {
  current: {
    origin: 'saved',
    provider: 'anthropic',
    defaultModel: SONNET,
    recipeModels: { 'site-profile': SONNET },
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

const fixture: SettingsResponse = {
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

const GEMINI = 'openrouter:google/gemini-nano-banana-2.1';
const FLUX = 'openrouter:black-forest-labs/flux-3-1-image';
const GOOGLE = 'google:gemini-nano-banana-2.1';

const imageProviders: SettingsResponse['imageProviders'] = [
  {
    id: 'openrouter',
    available: true,
    models: [
      { id: GEMINI, price: { usdPerImage: 0.04 } },
      { id: FLUX, price: null },
    ],
  },
  { id: 'google', available: false, models: [{ id: GOOGLE, price: null }] },
];

/** Texto salvo, OpenRouter com chave para imagem e Google sem; a imagem ainda na da instalação. */
const imageOpen: SettingsResponse = { ...saved, imageProviders };

/** O mesmo, com a escolha de imagem já salva. */
const imageSaved: SettingsResponse = {
  current: {
    origin: 'saved',
    provider: 'anthropic',
    defaultModel: SONNET,
    recipeModels: { 'site-profile': SONNET },
    image: { origin: 'saved', provider: 'openrouter', model: GEMINI },
    savedBy: 'admin@exemplo.com',
    savedAt: '2026-12-08T12:00:00.000Z',
  },
  providers,
  imageProviders,
};

/** Os dois provedores de imagem com chave. */
const imageBoth: SettingsResponse = {
  ...imageSaved,
  imageProviders: [
    imageProviders[0],
    { id: 'google', available: true, models: [{ id: GOOGLE, price: null }] },
  ] as SettingsResponse['imageProviders'],
};

const ok: ActionResult = { ok: true, message: 'feito' };

function renderForm(
  settings: SettingsResponse,
  result: { save?: ActionResult; test?: ActionResult } = {},
) {
  const save = vi.fn(() => Promise.resolve(result.save ?? ok));
  const test = vi.fn(() => Promise.resolve(result.test ?? ok));
  render(<ProviderSettingsForm options={providerFormOptions(settings)} save={save} test={test} />);
  return { save, test, user: userEvent.setup() };
}

const combobox = (label: string) => screen.getByRole('combobox', { name: fieldLabel(label) });

/** Abre a lista do campo e devolve as opções. */
async function open(user: ReturnType<typeof userEvent.setup>, label: string) {
  combobox(label).focus();
  await user.keyboard('{ArrowDown}');
  return screen.getAllByRole('option');
}

async function choose(user: ReturnType<typeof userEvent.setup>, label: string, option: RegExp) {
  await open(user, label);
  await user.click(screen.getByRole('option', { name: option }));
}

/** Valor mostrado no controle do campo (o react-select não o põe no `input`). */
const shown = (label: string) =>
  combobox(label).closest('.select')?.querySelector('.select-single-value')?.textContent ?? '';

describe('ProviderSettingsForm', () => {
  it('uma linha por receita do contrato, com o rótulo das telas de geração', () => {
    renderForm(saved);
    // Provedor, modelo padrão, as dez receitas e o par de imagem.
    expect(screen.getAllByRole('combobox')).toHaveLength(14);
    for (const label of ['Perfil do site', 'Pautas', 'article-write', 'example']) {
      expect(combobox(label)).toBeTruthy();
    }
  });

  it('provedor sem chave aparece desabilitado, com o motivo', async () => {
    const { user } = renderForm(saved);
    const options = await open(user, 'Provedor');
    expect(options.map((option) => option.textContent)).toEqual([
      'Anthropic',
      'OpenAI',
      'OpenRouter (sem chave)',
    ]);
    expect(options[2]?.className).toContain('cursor-not-allowed');
    expect(options[0]?.className).not.toContain('cursor-not-allowed');
    // Clicar na opção desabilitada não a escolhe: o provedor continua o mesmo.
    await user.click(options[2] as HTMLElement);
    expect(shown('Provedor')).toBe('Anthropic');
    expect(shown('Modelo padrão')).toContain(SONNET);
  });

  it('modelo com preço mostra o preço; sem preço, o aviso de custo desconhecido', async () => {
    const { user } = renderForm(saved);
    expect(priceText({ inputUsdPerMillion: 3, outputUsdPerMillion: 15 })).toBe(
      'entrada US$ 3,00 · saída US$ 15,00 por milhão de tokens',
    );
    expect(shown('Modelo padrão')).toBe(
      `${SONNET} (entrada US$ 3,00 · saída US$ 15,00 por milhão de tokens)`,
    );
    expect(screen.queryByText(UNKNOWN_COST_WARNING)).toBeNull();

    await choose(user, 'Modelo padrão', /claude-opus/);
    expect(shown('Modelo padrão')).toBe(`${OPUS} (sem preço cadastrado)`);
    expect(screen.getByText(UNKNOWN_COST_WARNING)).toBeTruthy();
  });

  it('trocar o provedor esvazia os modelos e troca as listas pelas do escolhido', async () => {
    const { user, save } = renderForm(saved);
    expect(shown('Perfil do site')).toContain(SONNET);

    await choose(user, 'Provedor', /^OpenAI$/);
    expect(shown('Modelo padrão')).toBe('');
    expect(shown('Perfil do site')).toBe('');
    const models = await open(user, 'Modelo padrão');
    expect(models.map((option) => option.textContent)).toEqual([`${GPT} (sem preço cadastrado)`]);

    // Sem modelo padrão, o envio para no campo e nada é salvo.
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.getByText('Escolha o modelo padrão')).toBeTruthy());
    expect(save).not.toHaveBeenCalled();
  });

  it('instalação em fixture: abre sem provedor escolhido, e salvar exige escolher', async () => {
    const { user, save } = renderForm(fixture);
    expect(shown('Provedor')).toBe('');
    expect(shown('Modelo padrão')).toBe('');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.getByText('Escolha o provedor')).toBeTruthy());
    expect(save).not.toHaveBeenCalled();
  });

  it('salvar envia a escolha sem as receitas deixadas sem modelo e confirma', async () => {
    const { user, save } = renderForm(saved, {
      save: { ok: true, message: 'Configuração do provedor de IA salva.' },
    });
    render(<ToastProvider />);
    await choose(user, 'Pautas', /claude-opus/);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save).toHaveBeenCalledWith({
      provider: 'anthropic',
      defaultModel: SONNET,
      recipeModels: { 'site-profile': SONNET, 'brief-suggestions': OPUS },
    });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Configuração do provedor de IA salva.'),
    );
  });

  it('a recusa do servidor ao salvar vai para o resumo', async () => {
    const { user } = renderForm(saved, { save: { ok: false, message: 'Nada foi salvo.' } });
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Nada foi salvo.'));
  });

  it('"Testar" usa o provedor e o modelo padrão do formulário, ainda não salvos', async () => {
    const { user, test, save } = renderForm(saved, {
      test: { ok: false, message: 'O teste falhou: Anthropic recusou a chamada (HTTP 401).' },
    });
    await choose(user, 'Modelo padrão', /claude-opus/);
    await user.click(screen.getByRole('button', { name: 'Testar' }));
    await waitFor(() => expect(test).toHaveBeenCalledWith({ provider: 'anthropic', model: OPUS }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('recusou a chamada (HTTP 401)'),
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('"Testar" com sucesso confirma; sem escolha, pede a escolha sem chamar o servidor', async () => {
    const first = renderForm(saved, { test: { ok: true, message: 'Teste concluído.' } });
    render(<ToastProvider />);
    await first.user.click(screen.getByRole('button', { name: 'Testar' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Teste concluído.'));
    act(() => toast.removeAll());
    cleanup();

    const second = renderForm(fixture);
    await second.user.click(screen.getByRole('button', { name: 'Testar' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'Escolha o provedor e o modelo padrão antes de testar.',
      ),
    );
    expect(second.test).not.toHaveBeenCalled();
  });
});

describe('ProviderSettingsForm: imagem', () => {
  it('os dois campos ficam no grupo "Imagem", com rótulo próprio', () => {
    renderForm(imageOpen);
    const group = screen.getByRole('group', { name: 'Imagem' });
    expect(group.contains(combobox('Provedor de imagem'))).toBe(true);
    expect(group.contains(combobox('Modelo de imagem'))).toBe(true);
  });

  it('provedor de imagem sem chave aparece desabilitado e não pode ser escolhido', async () => {
    const { user } = renderForm(imageSaved);
    const options = await open(user, 'Provedor de imagem');
    expect(options.map((option) => option.textContent)).toEqual([
      'OpenRouter',
      'Google (sem chave)',
    ]);
    expect(options[1]?.className).toContain('cursor-not-allowed');
    await user.click(options[1] as HTMLElement);
    expect(shown('Provedor de imagem')).toBe('OpenRouter');
    expect(shown('Modelo de imagem')).toContain(GEMINI);
  });

  it('modelo de imagem mostra o preço por imagem; sem preço, o aviso de custo desconhecido', async () => {
    const { user } = renderForm(imageSaved);
    expect(imagePriceText({ usdPerImage: 0.0075 })).toBe('US$ 0,0075 por imagem');
    expect(shown('Modelo de imagem')).toBe(`${GEMINI} (US$ 0,04 por imagem)`);
    expect(screen.queryByText(UNKNOWN_COST_WARNING)).toBeNull();

    await choose(user, 'Modelo de imagem', /flux/);
    expect(shown('Modelo de imagem')).toBe(`${FLUX} (sem preço cadastrado)`);
    expect(screen.getByText(UNKNOWN_COST_WARNING)).toBeTruthy();
  });

  it('trocar o provedor de imagem troca a lista e esvazia só o modelo de imagem', async () => {
    const { user } = renderForm(imageBoth);
    await choose(user, 'Provedor de imagem', /^Google$/);
    expect(shown('Modelo de imagem')).toBe('');
    expect(shown('Modelo padrão')).toContain(SONNET);
    expect(shown('Perfil do site')).toContain(SONNET);
    const models = await open(user, 'Modelo de imagem');
    expect(models.map((option) => option.textContent)).toEqual([
      `${GOOGLE} (sem preço cadastrado)`,
    ]);
  });

  it('trocar o provedor de texto esvazia só os modelos de texto', async () => {
    const { user } = renderForm(imageSaved);
    await choose(user, 'Provedor', /^OpenAI$/);
    expect(shown('Modelo padrão')).toBe('');
    expect(shown('Provedor de imagem')).toBe('OpenRouter');
    expect(shown('Modelo de imagem')).toContain(GEMINI);
  });

  it('com provedor de imagem e sem modelo, salvar para no campo do modelo', async () => {
    const { user, save } = renderForm(imageOpen);
    expect(shown('Provedor de imagem')).toBe('');
    await choose(user, 'Provedor de imagem', /^OpenRouter$/);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.getAllByText('Escolha o modelo de imagem')).toBeTruthy());
    expect(save).not.toHaveBeenCalled();
  });

  it('sem provedor de imagem, salvar envia a escolha de texto sem a de imagem', async () => {
    const { user, save } = renderForm(imageOpen);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save).toHaveBeenCalledWith({
      provider: 'anthropic',
      defaultModel: SONNET,
      recipeModels: { 'site-profile': SONNET },
    });
  });

  it('salvar envia a escolha de texto e a de imagem numa chamada só', async () => {
    const { user, save } = renderForm(imageOpen);
    await choose(user, 'Provedor de imagem', /^OpenRouter$/);
    await choose(user, 'Modelo de imagem', /flux/);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      provider: 'anthropic',
      defaultModel: SONNET,
      recipeModels: { 'site-profile': SONNET },
      image: { provider: 'openrouter', model: FLUX },
    });
  });

  it('a recusa do servidor vai para o resumo e a escolha de imagem continua preenchida', async () => {
    const { user } = renderForm(imageOpen, { save: { ok: false, message: 'Nada foi salvo.' } });
    await choose(user, 'Provedor de imagem', /^OpenRouter$/);
    await choose(user, 'Modelo de imagem', /flux/);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Nada foi salvo.'));
    expect(shown('Provedor de imagem')).toBe('OpenRouter');
    expect(shown('Modelo de imagem')).toContain(FLUX);
    expect(shown('Modelo padrão')).toContain(SONNET);
  });

  it('"Testar" continua só com o texto, mesmo com a imagem escolhida', async () => {
    const { user, test } = renderForm(imageSaved);
    await user.click(screen.getByRole('button', { name: 'Testar' }));
    await waitFor(() =>
      expect(test).toHaveBeenCalledWith({ provider: 'anthropic', model: SONNET }),
    );
  });
});
