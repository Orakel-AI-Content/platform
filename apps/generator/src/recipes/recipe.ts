// Receita (workspace#184, R1 a R3): o que o motor sabe de um tipo de texto. Diz de quais seções
// do perfil depende, o formato da saída e as instruções de base, com versão para cada geração
// informar o que a produziu. Módulo TypeScript, não arquivo de dados, para o schema de saída
// do @orakel/generator-contract ficar ligado ao tipo da saída.
import {
  SUMMARY_MAX_LENGTH,
  type Profile,
  type ProfileSectionId,
} from '@orakel/generator-contract';
import { z } from 'zod';

export type Recipe<Output = unknown> = {
  readonly id: string;
  /** Inteiro positivo; muda quando as instruções ou o formato mudam. */
  readonly version: number;
  /** Seções do perfil sem as quais a receita não roda, na ordem em que vão ao modelo. */
  readonly requiredSections: readonly ProfileSectionId[];
  /**
   * Schema da saída, o mesmo que o Backoffice usa (fica no pacote de contrato). A exceção é a
   * receita de escrita do artigo, cujo schema deriva do modelo de conteúdo e fica no motor.
   */
  readonly outputSchema: z.ZodType<Output>;
  /** Instruções de base: o que escrever e como, sem o perfil nem a instrução extra. */
  readonly instructions: string;
  /**
   * A receita precisa dos títulos dos artigos já publicados no site de origem do pedido
   * (workspace#169, platform#1144). Ausente: nenhuma leitura do publicado.
   */
  readonly readsPublishedTitles?: true;
  /**
   * A receita propõe um lote (workspace#169, R3; platform#1145): exige a `quantity` do pedido,
   * lê os `existingTopics` e devolve exatamente a quantidade. Ausente: os dois campos são
   * ignorados.
   */
  readonly batch?: RecipeBatch<Output>;
  /**
   * A receita usa como fato também as páginas consultadas e o material de consulta (workspace#171,
   * platform#1172): a regra estrutural dos fatos vai na versão ampliada (SOURCES_FACTS_RULE).
   * Ausente: só o perfil é fato, como em toda receita.
   */
  readonly factsFromSources?: true;
  /**
   * A receita lê a web (workspace#171, platform#1172): a etapa a chama pelo `callRecipeWithWeb`, e
   * a avaliação (`pnpm eval`) a roda com a busca do provedor ligada. Não liga a web na rota de
   * executar receita.
   */
  readonly readsWeb?: true;
};

/** Como contar e cortar os itens da saída de uma receita de lote. */
export type RecipeBatch<Output> = {
  /** Quantos itens a saída traz. */
  count(output: Output): number;
  /** A saída só com os primeiros `quantity` itens. */
  take(output: Output, quantity: number): Output;
};

/**
 * O schema da saída pedido ao LLM: o da receita e, na receita de lote, ao menos `quantity`
 * itens. Menos itens é saída fora do formato (a execução falha); o excesso a rota corta.
 */
export function batchOutputSchema<Output>(
  recipe: Recipe<Output>,
  quantity: number | undefined,
): z.ZodType<Output> {
  const { batch } = recipe;
  if (batch === undefined || quantity === undefined) return recipe.outputSchema;
  return recipe.outputSchema.refine((output) => batch.count(output) >= quantity, {
    message: `A saída traz menos de ${String(quantity)} itens`,
  });
}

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

/**
 * Títulos dos artigos publicados, na ordem do snapshot: o mínimo para a receita não repetir o
 * que já saiu. Páginas institucionais ficam fora; descrição, categorias e corpo não vão ao modelo.
 */
export function publishedTitles(snapshot: {
  readonly contents: readonly { readonly kind: string; readonly title: string }[];
}): string[] {
  return snapshot.contents
    .filter((content) => content.kind === 'article')
    .map((content) => content.title);
}

/**
 * Saída pedida ao LLM no ajuste por comentário (workspace#184, R4): a nova proposta no formato
 * da receita e o resumo atualizado dos ajustes, numa chamada só. O resumo tem o teto do
 * contrato; acima dele a saída está fora do formato, e não é cortada.
 */
export type AdjustOutput<Output = unknown> = { output: Output; summary: string };

export function adjustOutputSchema<Output>(
  recipe: Recipe<Output>,
): z.ZodType<AdjustOutput<Output>> {
  return z.object({
    output: recipe.outputSchema,
    summary: z.string().trim().min(1).max(SUMMARY_MAX_LENGTH),
  });
}

/**
 * Nome da saída estruturada de cada modo: guia o provedor e diz ao fixture o que devolver. Só
 * letras, dígitos, `_` e `-`, porque o nome vai ao provedor.
 */
export const ADJUST_OUTPUT_SUFFIX = '_adjust';

export function outputName(recipeId: string, mode: 'generate' | 'adjust'): string {
  return mode === 'adjust' ? `${recipeId}${ADJUST_OUTPUT_SUFFIX}` : recipeId;
}
