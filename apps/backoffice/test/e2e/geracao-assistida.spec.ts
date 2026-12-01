import { expect, test } from '@playwright/test';

import { asRole } from './auth.ts';

// Geração assistida de ponta a ponta (#1028, workspace#184) contra a pilha local, com o motor em
// LLM_MODEL=fixture (infra/local/compose.override.yaml): na tela de exemplo, a pessoa pede o
// texto, ajusta com um comentário e aceita, e só então o texto vai para o campo. Só na pilha
// (`@stack`): a camada telas não tem motor. Seção ausente, motor parado e o 404 sem
// E2E_ERROR_ROUTE ficam nos testes da pasta `teste-de-geracao` (ADR 0019 da raiz).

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
