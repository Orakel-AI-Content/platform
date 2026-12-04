import { expect, test } from '@playwright/test';

import { asRole } from './auth.ts';

// Geração assistida de ponta a ponta (#1028, workspace#184) contra a pilha local, com o motor em
// LLM_MODEL=fixture (infra/local/compose.override.yaml): na tela de exemplo, a pessoa pede o
// texto, ajusta com um comentário e aceita, e só então o texto vai para o campo. Só na pilha
// (`@stack`): a camada telas não tem motor. Seção ausente, motor parado e o 404 sem
// E2E_ERROR_ROUTE ficam nos testes da pasta `teste-de-geracao` (ADR 0019 da raiz).
// No perfil do site (platform#1112), a pessoa pede a proposta das cinco seções, ajusta, aceita
// parte delas e salva; a descrição vazia e a origem do pedido ficam nos testes da tela e das ações.

/** Saída fixa da receita de exemplo no fixture do motor (apps/generator/src/llm/fixture.ts). */
const FIXTURE_TEXT =
  'Texto de teste do modo fixture: um site de exemplo para quem chega pela primeira vez.';

test(
  'pede, ajusta com um comentário e aceita a proposta da receita de exemplo',
  { tag: '@stack' },
  async ({ page }) => {
    await asRole(page, 'editor');
    await page.goto('/teste-de-geracao');
    await page.getByLabel('Tema e público').fill('Café especial para quem está começando.');
    await page.getByLabel('Linha editorial e estilo').fill('Didático e próximo.');
    // Exato: o nome da gaveta ("Gerar apresentação do site") também contém o rótulo.
    const field = page.getByLabel('Apresentação do site', { exact: true });
    await field.fill('Valor anterior');

    await page.getByRole('button', { name: 'Gerar com IA' }).click();
    const drawer = page.getByRole('dialog', { name: 'Gerar apresentação do site' });
    await drawer.getByRole('button', { name: 'Gerar proposta' }).click();

    const proposal = drawer.getByRole('region', { name: 'Proposta' });
    await expect(proposal).toContainText('Receita example, versão 1');
    await expect(proposal).toContainText(FIXTURE_TEXT);
    await expect(field).toHaveValue('Valor anterior');

    const comment = drawer.getByRole('textbox', { name: 'Comentário para ajustar' });
    await comment.fill('Deixe mais curto.');
    await drawer.getByRole('button', { name: 'Pedir ajuste' }).click();
    // A nova proposta chega quando o painel sai da espera e limpa o comentário.
    await expect(drawer.getByRole('status')).toHaveText('');
    await expect(comment).toHaveValue('');
    await expect(proposal).toContainText(FIXTURE_TEXT);
    await expect(field).toHaveValue('Valor anterior');

    await drawer.getByRole('button', { name: 'Aceitar' }).click();
    await expect(drawer).toBeHidden();
    await expect(field).toHaveValue(FIXTURE_TEXT);
  },
);

/** Saída fixa da receita do perfil no fixture do motor (apps/generator/src/llm/fixture.ts). */
const FIXTURE_PROFILE = {
  'Tema e público': 'Tema e público de teste do modo fixture.',
  'Linha editorial e estilo': 'Linha editorial de teste do modo fixture.',
  SEO: 'SEO de teste do modo fixture.',
  Monetização: 'Monetização de teste do modo fixture.',
  'Estilo visual': 'Estilo visual de teste do modo fixture.',
};

test(
  'propõe o perfil do site, ajusta, aceita parte das seções e só grava ao salvar',
  { tag: '@stack' },
  async ({ page }) => {
    const stamp = Date.now();
    await asRole(page, 'editor');
    await page.goto('/sites/exemplo-a/perfil');
    // O título da seção também nomeia a `section`: o campo é o `textbox` com o rótulo.
    const field = (label: string) => page.getByRole('textbox', { name: label, exact: true });
    const save = async () => {
      await page.getByRole('button', { name: 'Salvar' }).click();
      await expect(page.getByText('Perfil salvo.')).toBeVisible();
    };

    // Ponto de partida conhecido, gravado: descrição, duas seções e a ficha de fatos.
    await field('Descrição curta').fill(`Café especial para iniciantes (${stamp}).`);
    await field('Tema e público').fill(`Tema salvo ${stamp}`);
    await field('SEO').fill(`SEO salvo ${stamp}`);
    await field('Responsável').fill(`Responsável ${stamp}`);
    await save();

    const propose = async () => {
      await page.getByRole('button', { name: 'Propor com IA' }).click();
      const drawer = page.getByRole('dialog', { name: 'Propor o perfil com IA' });
      await drawer.getByRole('button', { name: 'Gerar proposta' }).click();
      const proposal = drawer.getByRole('region', { name: 'Proposta' });
      await expect(proposal).toContainText('Receita site-profile, versão 1');
      for (const text of Object.values(FIXTURE_PROFILE)) await expect(proposal).toContainText(text);
      return { drawer, proposal };
    };

    // Aceitar sem salvar não grava: recarregar volta ao perfil gravado.
    let { drawer } = await propose();
    await drawer.getByRole('button', { name: 'Aceitar' }).click();
    await expect(drawer).toBeHidden();
    await expect(field('Tema e público')).toHaveValue(FIXTURE_PROFILE['Tema e público']);
    await page.reload();
    await expect(field('Tema e público')).toHaveValue(`Tema salvo ${stamp}`);

    // Ajusta, desmarca SEO e aceita: só as marcadas vão para o formulário.
    const opened = await propose();
    drawer = opened.drawer;
    const comment = drawer.getByRole('textbox', { name: 'Comentário para ajustar' });
    await comment.fill('Mais direto.');
    await drawer.getByRole('button', { name: 'Pedir ajuste' }).click();
    await expect(drawer.getByRole('status')).toHaveText('');
    await expect(comment).toHaveValue('');
    await expect(opened.proposal).toContainText(FIXTURE_PROFILE.SEO);
    await opened.proposal.getByRole('checkbox', { name: 'SEO' }).uncheck();
    await drawer.getByRole('button', { name: 'Aceitar' }).click();
    await expect(drawer).toBeHidden();

    await expect(field('Tema e público')).toHaveValue(FIXTURE_PROFILE['Tema e público']);
    await expect(field('Estilo visual')).toHaveValue(FIXTURE_PROFILE['Estilo visual']);
    await expect(field('SEO')).toHaveValue(`SEO salvo ${stamp}`);
    await expect(field('Responsável')).toHaveValue(`Responsável ${stamp}`);

    await save();
    await page.reload();
    await expect(field('Tema e público')).toHaveValue(FIXTURE_PROFILE['Tema e público']);
    await expect(field('Linha editorial e estilo')).toHaveValue(
      FIXTURE_PROFILE['Linha editorial e estilo'],
    );
    await expect(field('SEO')).toHaveValue(`SEO salvo ${stamp}`);
    await expect(field('Responsável')).toHaveValue(`Responsável ${stamp}`);
  },
);
