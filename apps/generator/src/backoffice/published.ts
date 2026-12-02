// Leitura do publicado (workspace#186, platform#1073): o snapshot de um site pela API de
// exportação do Backoffice, com o GENERATOR_TOKEN (motor → Backoffice). Somente leitura: o único
// acesso é o `readSnapshot` do @orakel/content-client/v1, um GET na rota de snapshot.
//
// Falha (rede, HTTP, snapshot inválido ou cortado) vira StageError: a etapa não conclui e o job
// falha, sujeito às tentativas da fila; o motor não cai. A mensagem leva só o site e os códigos
// das issues, nunca o token.
import { readSnapshot, type ReadSnapshot } from '@orakel/content-client/v1';
import { StageError } from '../pipelines/pipeline.ts';

export type PublishedSource = {
  /** Backoffice na rede interna (BACKOFFICE_URL). */
  readonly baseUrl: string;
  /** GENERATOR_TOKEN: vai só no cabeçalho Authorization. */
  readonly token: string;
  /** Só para os testes. */
  readonly fetch?: typeof fetch;
};

/** Snapshot publicado de um site, já validado. */
export type ReadPublished = (siteId: string, signal?: AbortSignal) => Promise<ReadSnapshot>;

export function createPublishedReader(source: PublishedSource): ReadPublished {
  return async (siteId, signal) => {
    const result = await readSnapshot({
      baseUrl: source.baseUrl,
      site: siteId,
      token: source.token,
      ...(source.fetch === undefined ? {} : { fetch: source.fetch }),
      ...(signal === undefined ? {} : { signal }),
    });
    if (result.ok) return result.value;
    const codes = [...new Set(result.issues.map((issue) => issue.code))].join(', ');
    throw new StageError(`Leitura do publicado do site ${siteId} falhou: ${codes}`);
  };
}
