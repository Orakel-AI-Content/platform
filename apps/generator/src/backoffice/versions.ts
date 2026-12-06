// Entrega da versão corrigida (workspace#172, R4; platform#1189): grava a versão seguinte de um
// conteúdo devolvido pela rota interna de versões do Backoffice
// (`POST /api/internal/v1/contents/<id>/versions`), com o GENERATOR_TOKEN (motor → Backoffice). A
// versão nasce "em revisão", em nome do ator do gerador, com a avaliação nova no lugar do parecer;
// o motor nunca aprova nem publica.
//
// A rota exige que a versão-base ainda seja a devolução pendente: se o editor já mexeu no artigo,
// responde 409 e nada é gravado. Ela não tem chave de entrega: repetir a chamada depois de um 201
// também responde 409, porque a base deixou de ser a versão mais recente. Toda recusa (409, 401,
// 404, 422…) é um DeliveryRefusedError, com o status e os códigos das issues; resposta sem id,
// rede ou prazo viram StageError. A mensagem leva o site, o conteúdo, o status, o título do
// problema e os códigos, nunca o token nem o corpo enviado.
import type { ArticleAssessment } from '@orakel/generator-contract';
import { z } from 'zod';
import { StageError } from '../pipelines/pipeline.ts';
import {
  CONTENTS_PATH,
  DELIVERY_TIMEOUT_MS,
  DeliveryRefusedError,
  type DeliveredContent,
  type DeliveryTarget,
} from './contents.ts';

/** Rota interna de versões de um conteúdo. */
export function versionsPath(contentId: number): string {
  return `${CONTENTS_PATH}/${String(contentId)}/versions`;
}

/** Status com que a rota recusa a versão-base que não é mais a devolução pendente. */
export const BASE_OUTDATED_STATUS = 409;

export type VersionDelivery = {
  readonly siteId: string;
  /** O conteúdo devolvido, que ganha a versão seguinte. */
  readonly contentId: number;
  /** A versão devolvida, sobre a qual a correção foi feita. */
  readonly baseVersion: number;
  readonly content: DeliveredContent;
  /** Avaliação da versão corrigida, no formato do contrato. */
  readonly assessment: ArticleAssessment;
};

/** Grava a versão seguinte do conteúdo, "em revisão", e devolve o id dele no site. */
export type DeliverVersion = (delivery: VersionDelivery) => Promise<{ id: number }>;

const Created = z.object({ id: z.number().int().positive() });
const Problem = z.object({
  title: z.string().optional(),
  issues: z.array(z.object({ code: z.string() })).optional(),
});

export function createVersionDeliverer(target: DeliveryTarget): DeliverVersion {
  const doFetch = target.fetch ?? fetch;
  return async ({ siteId, contentId, baseVersion, content, assessment }) => {
    const subject = `Entrega da versão do conteúdo ${String(contentId)} ao site ${siteId}`;
    let response: Response;
    try {
      response = await doFetch(new URL(versionsPath(contentId), target.baseUrl), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${target.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ siteId, baseVersion, content, assessment }),
        signal: AbortSignal.timeout(target.timeoutMs ?? DELIVERY_TIMEOUT_MS),
      });
    } catch (error) {
      // A mensagem do fetch não entra: só o tipo do erro (prazo ou rede).
      const kind =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
          ? 'prazo'
          : 'rede';
      throw new StageError(`${subject}: Backoffice inacessível (${kind})`);
    }

    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 201) {
      const created = Created.safeParse(body);
      if (created.success) return { id: created.data.id };
      throw new StageError(`${subject}: resposta 201 sem o id do conteúdo`);
    }
    const problem = Problem.safeParse(body);
    const codes = problem.success
      ? [...new Set((problem.data.issues ?? []).map((issue) => issue.code))]
      : [];
    const suffix = codes.length === 0 ? '' : ` [${codes.join(', ')}]`;
    if (response.status === BASE_OUTDATED_STATUS) {
      throw new DeliveryRefusedError(
        `${subject} recusada (409): versão-base ${String(baseVersion)} desatualizada${suffix}`,
        response.status,
        codes,
      );
    }
    const title = problem.success ? (problem.data.title ?? '') : '';
    throw new DeliveryRefusedError(
      [
        `${subject} recusada (${String(response.status)})`,
        title === '' ? '' : `: ${title}`,
        suffix,
      ].join(''),
      response.status,
      codes,
    );
  };
}
