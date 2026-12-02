// Pipeline (workspace#186, platform#1067): a lista ordenada de etapas que produz um artigo. Cada
// etapa roda num job da fila do motor e devolve um resultado em JSON, gravado em
// generator.production_steps; a seguinte recebe o pedido da produção e os resultados das
// anteriores. A etapa não fala com o banco nem com o LLM direto: a chamada paga passa pelo
// `callRecipe` do contexto, já registrada em generator.executions e ligada à etapa; a leitura do
// publicado, pelo `readPublished`, já presa ao site do pedido.
import type { ReadSnapshot } from '@orakel/content-client/v1';
import type { ProduceArticleRequest } from '@orakel/generator-contract';
import type { RecipePrompt } from '../recipes/prompt.ts';
import type { Recipe } from '../recipes/recipe.ts';

/** Resultado de uma etapa: objeto JSON, gravado como veio. */
export type StageResult = Readonly<Record<string, unknown>>;

export type StageContext = {
  /** O pedido da produção, como o Backoffice o mandou (já validado pelo contrato). */
  readonly request: ProduceArticleRequest;
  /** Resultados das etapas anteriores, pelo id da etapa. */
  readonly previous: Readonly<Record<string, StageResult>>;
  /**
   * Chamada paga a uma receita: abre a execução ligada à etapa, chama o LLM e fecha a execução.
   * Devolve a saída no formato da receita; falha (registro, provedor, saída) vira exceção, e a
   * etapa não conclui.
   */
  readonly callRecipe: <Output>(recipe: Recipe<Output>, prompt: RecipePrompt) => Promise<Output>;
  /**
   * Snapshot publicado do site do pedido, pela API de exportação do Backoffice (só leitura). A
   * etapa não escolhe o site nem vê a credencial; Backoffice fora do ar vira StageError.
   */
  readonly readPublished: () => Promise<ReadSnapshot>;
};

export type Stage = {
  /** Id estável da etapa (StageIdSchema do contrato), único no pipeline. */
  readonly id: string;
  readonly run: (context: StageContext) => Promise<StageResult>;
};

export type Pipeline = {
  /** Id do pipeline (PipelineIdSchema do contrato), o `pipelineId` do pedido. */
  readonly id: string;
  /** Etapas na ordem em que rodam; ao menos uma. */
  readonly stages: readonly Stage[];
};

/** Erro de uma etapa: a etapa não conclui e o job falha (o Graphile tenta de novo). */
export class StageError extends Error {
  override name = 'StageError';
}
