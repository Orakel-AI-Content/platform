// Receita (workspace#184, R1 a R3): o que o motor sabe de um tipo de texto. Diz de quais seções
// do perfil depende, o formato da saída e as instruções de base, com versão para cada geração
// informar o que a produziu. Módulo TypeScript, não arquivo de dados, para o schema de saída
// do @orakel/generator-contract ficar ligado ao tipo da saída.
import type { Profile, ProfileSectionId } from '@orakel/generator-contract';
import type { z } from 'zod';

export type Recipe<Output = unknown> = {
  readonly id: string;
  /** Inteiro positivo; muda quando as instruções ou o formato mudam. */
  readonly version: number;
  /** Seções do perfil sem as quais a receita não roda, na ordem em que vão ao modelo. */
  readonly requiredSections: readonly ProfileSectionId[];
  /** Schema da saída, o mesmo que o Backoffice usa (fica no pacote de contrato). */
  readonly outputSchema: z.ZodType<Output>;
  /** Instruções de base: o que escrever e como, sem o perfil nem a instrução extra. */
  readonly instructions: string;
};

/**
 * Rótulos das seções para o modelo, em pt-BR. O contrato só conhece os ids; os rótulos da
 * tela ficam no Backoffice.
 */
export const SECTION_LABELS: Record<ProfileSectionId, string> = {
  theme_audience: 'Tema e público',
  editorial_style: 'Linha editorial e estilo',
  seo: 'SEO',
  monetization: 'Monetização',
  visual_style: 'Estilo visual',
  fact_sheet: 'Ficha de fatos',
};

/** Texto da seção, ou vazio quando ela está ausente ou só tem espaços. */
export function sectionText(profile: Profile, id: ProfileSectionId): string {
  return profile[id]?.trim() ?? '';
}

/**
 * Ids das seções exigidas pela receita que estão ausentes ou vazias, na ordem da receita.
 * Lista vazia: a receita pode rodar.
 */
export function missingSections(recipe: Recipe, profile: Profile): ProfileSectionId[] {
  return recipe.requiredSections.filter((id) => sectionText(profile, id) === '');
}
