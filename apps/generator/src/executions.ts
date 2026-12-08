// Registro de execuções de receita (workspace#185, R1; platform#1035). A rota abre o registro
// (`running`) antes de chamar o modelo e o fecha com o desfecho: nenhuma chamada paga acontece
// sem uma linha em generator.executions. Abrir falha → a rota não chama o modelo.
//
// O que entra na linha vem do pedido já validado pelo contrato e da rota; o Bearer, a chave do
// provedor e a mensagem de erro do provedor nunca chegam aqui. Linhas que ficarem `running`
// depois de uma queda são fechadas na partida seguinte (src/productions/recover.ts).
import type { RecipeRef, RunInputs, RunSource } from '@orakel/generator-contract';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import { executions, type FinishedOutcome } from './db/schema.ts';
import type { TokenUsage } from './pricing.ts';

/**
 * Motivo estável de uma falha, para agrupar em consulta; a mensagem da resposta pode mudar de
 * redação, o motivo não.
 */
export const FAILURE_REASONS = [
  'provider_timeout',
  'provider_error',
  'invalid_output',
  'internal',
  /** O provedor do modelo em vigor não tem chave no motor; nada foi chamado (platform#1256). */
  'provider_key_missing',
  /** O processo caiu com a chamada em curso; fechada na partida seguinte (platform#1068). */
  'interrupted',
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

export type OpenExecution = {
  source: RunSource | undefined;
  recipe: RecipeRef;
  inputs: RunInputs;
  /** O pedido ao modelo, como o generateText o recebe. */
  prompt: { system: string; prompt: string };
  /** Modelo configurado para a receita; trocado pelo que respondeu ao fechar. */
  model: string;
  startedAt: Date;
  /** A etapa de produção que paga a execução (`production_steps.id`); ausente fora de produção. */
  stepId?: number;
};

/** Como a execução terminou: desfecho, modelo, uso e custo. */
export type ExecutionEnd = {
  /** O modelo que respondeu, ou o configurado quando não houve resposta. */
  model: string;
  /** `null` quando o provedor não informou o uso: desconhecido, não zero. */
  usage: TokenUsage | null;
  /** `null` quando desconhecido (sem uso ou modelo fora da tabela de preços). */
  costUsd: number | null;
} & (
  | { outcome: Extract<FinishedOutcome, 'succeeded'> }
  | { outcome: Extract<FinishedOutcome, 'failed'>; reason: FailureReason }
);

export type CloseExecution = ExecutionEnd & { finishedAt: Date };

export interface ExecutionLog {
  /** Grava a linha `running` e devolve o id opaco dela (o `runId` da resposta). */
  open(execution: OpenExecution): Promise<string>;
  /** Fecha a linha aberta com o desfecho; a duração sai do início gravado e de `finishedAt`. */
  close(id: string, execution: CloseExecution): Promise<void>;
}

export class ExecutionNotOpenError extends Error {
  override name = 'ExecutionNotOpenError';
}

export function createExecutionLog(db: Db): ExecutionLog {
  return {
    async open({ source, recipe, inputs, prompt, model, startedAt, stepId }) {
      const [row] = await db
        .insert(executions)
        .values({
          siteId: source?.siteId ?? null,
          contentId: source?.contentId ?? null,
          recipeId: recipe.id,
          recipeVersion: recipe.version,
          inputs,
          prompt: JSON.stringify(prompt),
          model,
          outcome: 'running',
          startedAt,
          stepId: stepId ?? null,
        })
        .returning({ id: executions.id });
      if (row === undefined) throw new Error('INSERT da execução não devolveu o id');
      return String(row.id);
    },

    async close(id, execution) {
      const finishedAt = execution.finishedAt.toISOString();
      const updated = await db
        .update(executions)
        .set({
          model: execution.model,
          inputTokens: execution.usage?.inputTokens ?? null,
          outputTokens: execution.usage?.outputTokens ?? null,
          costUsd: execution.costUsd,
          // Duração no banco, a partir do início que ele mesmo guardou.
          durationMs: sql`greatest(0, round(extract(epoch from (${finishedAt}::timestamptz - ${executions.startedAt})) * 1000))::int`,
          outcome: execution.outcome,
          failureReason: execution.outcome === 'failed' ? execution.reason : null,
          finishedAt: execution.finishedAt,
        })
        .where(and(eq(executions.id, Number(id)), eq(executions.outcome, 'running')))
        .returning({ id: executions.id });
      if (updated.length === 0) throw new ExecutionNotOpenError(`Execução ${id} não está aberta`);
    },
  };
}
