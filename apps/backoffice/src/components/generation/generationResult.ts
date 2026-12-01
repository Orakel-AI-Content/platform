import type { ProfileSectionId, RecipeRef } from '@orakel/generator-contract';

// Resultado das ações de geração assistida (workspace#184): o que a Server Action da tela
// devolve ao `GenerationDrawer`. Sem `'use client'`, para a Server Action importar os tipos.
// A tela traduz a falha do cliente do motor (`GeneratorFailure`) nestes dois motivos: seção do
// perfil ausente, que a pessoa resolve no perfil, e qualquer outra falha, que vale repetir.

export type GenerationResult<T> =
  | { ok: true; output: T; recipe: RecipeRef; summary: string }
  | { ok: false; reason: 'missing_sections'; missingSections: ProfileSectionId[] }
  | { ok: false; reason: 'failure'; message: string };

/** O que o ajuste recebe: a proposta aberta, o comentário e o resumo da resposta anterior. */
export type AdjustRequest<T> = { currentOutput: T; comment: string; summary: string };

/** Rótulos das seções do perfil do site; o contrato só conhece os ids. */
export const PROFILE_SECTION_LABEL: Record<ProfileSectionId, string> = {
  theme_audience: 'Tema e público',
  editorial_style: 'Linha editorial e estilo',
  seo: 'SEO',
  monetization: 'Monetização',
  visual_style: 'Estilo visual',
  fact_sheet: 'Ficha de fatos',
};
