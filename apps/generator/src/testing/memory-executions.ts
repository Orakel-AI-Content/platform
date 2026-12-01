// Registro de execuções em memória, só para os testes unitários (pnpm test roda sem Postgres).
// Guarda o que a implementação do Postgres gravaria, coluna por coluna; a de verdade é testada
// em test/contract/execution-log.contract.test.ts.
import {
  ExecutionNotOpenError,
  type CloseExecution,
  type ExecutionLog,
  type OpenExecution,
} from '../executions.ts';

export type MemoryExecution = { id: string; open: OpenExecution; close?: CloseExecution };

export type MemoryExecutionLog = ExecutionLog & {
  readonly rows: MemoryExecution[];
  /** Faz o próximo `open` falhar, como um banco fora do ar. */
  failOpen(error?: Error): void;
  /** Faz o próximo `close` falhar. */
  failClose(error?: Error): void;
};

export function memoryExecutionLog(): MemoryExecutionLog {
  const rows: MemoryExecution[] = [];
  let openError: Error | undefined;
  let closeError: Error | undefined;
  return {
    rows,
    failOpen(error = new Error('connect ECONNREFUSED 127.0.0.1:5432')) {
      openError = error;
    },
    failClose(error = new Error('connect ECONNREFUSED 127.0.0.1:5432')) {
      closeError = error;
    },
    open(execution) {
      if (openError !== undefined) {
        const error = openError;
        openError = undefined;
        return Promise.reject(error);
      }
      const id = String(rows.length + 1);
      rows.push({ id, open: structuredClone(execution) });
      return Promise.resolve(id);
    },
    close(id, execution) {
      if (closeError !== undefined) {
        const error = closeError;
        closeError = undefined;
        return Promise.reject(error);
      }
      const row = rows.find((candidate) => candidate.id === id);
      if (row === undefined || row.close !== undefined) {
        return Promise.reject(new ExecutionNotOpenError(`Execução ${id} não está aberta`));
      }
      row.close = structuredClone(execution);
      return Promise.resolve();
    },
  };
}
