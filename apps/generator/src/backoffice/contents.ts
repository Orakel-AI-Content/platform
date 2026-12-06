// Entrega do artigo pronto (workspace#186, platform#1074): cria o conteúdo no Backoffice pela
// rota interna (`POST /api/internal/v1/contents`), com o GENERATOR_TOKEN (motor → Backoffice). O
// conteúdo nasce "em revisão", em nome do ator do gerador, que não aprova nem publica: esta é a
// única rota de escrita que o motor chama no Backoffice.
//
// A chave de entrega torna a chamada idempotente no site (platform#1065): repetir a mesma chave
// devolve 200 com o conteúdo já criado, em vez de 201 e um conteúdo novo. As duas respostas são
// sucesso. Recusa (401, 404, 422…), resposta sem id, rede ou prazo viram StageError: a etapa não
// conclui e o job falha, sujeito às tentativas da fila. A mensagem leva o site, o status, o título
// do problema e os códigos das issues, nunca o token nem o corpo enviado. A recusa é um
// DeliveryRefusedError, que também carrega os códigos: a etapa que entrega decide por eles (ex.:
// slug em uso), sem interpretar a mensagem.
//
// A avaliação do artigo (workspace#172, platform#1184) vai no corpo, ao lado do conteúdo, só quando
// a etapa a manda: sem ela, o corpo é o mesmo de antes, sem o campo `assessment`.
import type { ArticleAssessment } from '@orakel/generator-contract';
import { z } from 'zod';
import { StageError } from '../pipelines/pipeline.ts';

/** Rota interna de criação de conteúdo pelo gerador. */
export const CONTENTS_PATH = '/api/internal/v1/contents';

/** Prazo da criação pela rota interna, como o `postContent` do Backoffice. */
export const DELIVERY_TIMEOUT_MS = 30_000;

export type DeliveryTarget = {
  /** Backoffice na rede interna (BACKOFFICE_URL). */
  readonly baseUrl: string;
  /** GENERATOR_TOKEN: vai só no cabeçalho Authorization. */
  readonly token: string;
  readonly timeoutMs?: number;
  /** Só para os testes. */
  readonly fetch?: typeof fetch;
};

/** Artigo entregue: o corpo `content` da rota, validado lá pela mesma regra da tela. */
export type DeliveredContent = Readonly<Record<string, unknown>> & {
  readonly blocks: readonly Readonly<Record<string, unknown>>[];
};

export type Delivery = {
  readonly siteId: string;
  /** Chave de entrega: a mesma em toda tentativa da mesma produção. */
  readonly deliveryKey: string;
  readonly content: DeliveredContent;
  /** Avaliação da etapa `assess`, guardada pelo Backoffice na versão criada; opcional. */
  readonly assessment?: ArticleAssessment;
};

/** Recusa da rota interna: um StageError com o status e os códigos das issues, sem repetição. */
export class DeliveryRefusedError extends StageError {
  readonly status: number;
  readonly codes: readonly string[];

  constructor(message: string, status: number, codes: readonly string[]) {
    super(message);
    this.status = status;
    this.codes = codes;
  }
}

/** Cria o conteúdo (ou devolve o já criado pela chave) e devolve o id dele no site. */
export type DeliverContent = (delivery: Delivery) => Promise<{ id: number }>;

const Created = z.object({ id: z.number().int().positive() });
const Problem = z.object({
  title: z.string().optional(),
  issues: z.array(z.object({ code: z.string() })).optional(),
});

export function createContentDeliverer(target: DeliveryTarget): DeliverContent {
  const doFetch = target.fetch ?? fetch;
  return async ({ siteId, deliveryKey, content, assessment }) => {
    let response: Response;
    try {
      response = await doFetch(new URL(CONTENTS_PATH, target.baseUrl), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${target.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          siteId,
          deliveryKey,
          content,
          ...(assessment === undefined ? {} : { assessment }),
        }),
        signal: AbortSignal.timeout(target.timeoutMs ?? DELIVERY_TIMEOUT_MS),
      });
    } catch (error) {
      // A mensagem do fetch não entra: só o tipo do erro (prazo ou rede).
      const kind =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
          ? 'prazo'
          : 'rede';
      throw new StageError(`Entrega ao site ${siteId}: Backoffice inacessível (${kind})`);
    }

    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 201 || response.status === 200) {
      const created = Created.safeParse(body);
      if (created.success) return { id: created.data.id };
      throw new StageError(
        `Entrega ao site ${siteId}: resposta ${String(response.status)} sem o id do conteúdo`,
      );
    }
    const problem = Problem.safeParse(body);
    const title = problem.success ? (problem.data.title ?? '') : '';
    const codes = problem.success
      ? [...new Set((problem.data.issues ?? []).map((issue) => issue.code))]
      : [];
    throw new DeliveryRefusedError(
      [
        `Entrega ao site ${siteId} recusada (${String(response.status)})`,
        title === '' ? '' : `: ${title}`,
        codes.length === 0 ? '' : ` [${codes.join(', ')}]`,
      ].join(''),
      response.status,
      codes,
    );
  };
}
