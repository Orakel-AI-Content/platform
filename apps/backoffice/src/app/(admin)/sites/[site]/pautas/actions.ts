'use server';

import type { Issue, Result } from '@orakel/content-model';
import { revalidatePath } from 'next/cache';

import { currentActor } from '@/auth/request-actor.ts';
import type { Actor } from '@/domain/access/rbac.ts';
import type { EntityFormResult } from '@/components/editorial/EntityForms';
import type { NewBriefProductionResult } from '@/components/briefs/ProduceNewBrief.tsx';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import { getDb, type Executor } from '@/db/client.ts';
import {
  addBriefAttachment,
  removeBriefAttachment,
  type BriefAttachmentInput,
} from '@/domain/briefs/attachments.ts';
import {
  createBrief,
  deleteBrief,
  discardBrief,
  reorderBriefs,
  retryBrief,
  updateBrief,
  type BriefInput,
} from '@/domain/briefs/briefs.ts';
import { dispatchBrief, type DispatchOptions } from '@/domain/briefs/dispatch.ts';
import { produceArticle } from '@/domain/generator/client.ts';
import { getEnv } from '@/env.ts';

// Ações da tela Pautas (workspace#169, R1 e R2): permissão (content.write), tema vazio, autor de
// outro site, pauta que já não aguarda e fila velha ficam no domínio, numa transação; aqui só a
// tradução do Result, como nas ações das outras telas do site. A fila não vai para o site: nada de mudança
// pendente. O valor chega do cliente sem tipo garantido; o domínio confere.

const NO_SESSION = 'Sessão inválida; entre de novo.';

const queuePath = (siteId: string) => `/sites/${siteId}/pautas`;

const briefPath = (siteId: string, briefId: number) => `${queuePath(siteId)}/${briefId}`;

function refused(message: string, issues: readonly Issue[]): EntityFormResult {
  return {
    ok: false,
    message,
    issues: issues.map((issue) => ({
      path: issue.path.map((key) => (typeof key === 'number' ? key : String(key))),
      message: issue.message,
    })),
  };
}

/** A primeira recusa do domínio, numa frase, para o `ActionAlert` da lista. */
function firstIssue(fallback: string, issues: readonly Issue[]): string {
  return issues[0]?.message ?? fallback;
}

/** Sessão, transação e domínio; `null` sem sessão. */
async function inTransaction<T>(
  run: (tx: Executor, actor: Actor) => Promise<Result<T>>,
): Promise<Result<T> | null> {
  const actor = await currentActor();
  if (!actor.ok) return null;
  return getDb().db.transaction((tx) => run(tx, actor.value));
}

function briefInput(value: unknown): BriefInput {
  const record = (value ?? {}) as Partial<Record<keyof BriefInput, unknown>>;
  return { topic: record.topic, authorId: record.authorId };
}

/** Cadastra a pauta no fim da fila do site. */
export async function createBriefAction(siteId: string, value: unknown): Promise<EntityFormResult> {
  const result = await inTransaction((tx, actor) =>
    createBrief(tx, actor, siteId, briefInput(value)),
  );
  if (result === null) return { ok: false, message: NO_SESSION, issues: [] };
  if (!result.ok) return refused('Não foi possível cadastrar a pauta.', result.issues);
  revalidatePath(queuePath(siteId));
  return { ok: true, message: 'Pauta cadastrada no fim da fila.' };
}

/** Troca o tema e o autor de uma pauta que aguarda. */
export async function updateBriefAction(
  siteId: string,
  briefId: number,
  value: unknown,
): Promise<EntityFormResult> {
  const result = await inTransaction((tx, actor) =>
    updateBrief(tx, actor, siteId, briefId, briefInput(value)),
  );
  if (result === null) return { ok: false, message: NO_SESSION, issues: [] };
  if (!result.ok) return refused('Não foi possível salvar a pauta.', result.issues);
  revalidatePath(queuePath(siteId));
  return { ok: true, message: 'Pauta salva.' };
}

/** Exclui uma pauta que aguarda. */
export async function deleteBriefAction(siteId: string, briefId: number): Promise<ActionResult> {
  const result = await inTransaction((tx, actor) => deleteBrief(tx, actor, siteId, briefId));
  if (result === null) return { ok: false, message: NO_SESSION };
  if (!result.ok) {
    return { ok: false, message: firstIssue('Não foi possível excluir a pauta.', result.issues) };
  }
  revalidatePath(queuePath(siteId));
  return { ok: true, message: 'Pauta excluída.' };
}

// Pauta parada (workspace#174, R4): tentar de novo a devolve à fila, sem pedir nada ao motor;
// descartar a tira da rodada. Pauta que não está parada e permissão ficam no domínio.

/** Devolve a pauta parada à fila, aguardando na mesma posição. */
export async function retryBriefAction(siteId: string, briefId: number): Promise<ActionResult> {
  const result = await inTransaction((tx, actor) => retryBrief(tx, actor, siteId, briefId));
  if (result === null) return { ok: false, message: NO_SESSION };
  if (!result.ok) {
    return {
      ok: false,
      message: firstIssue('Não foi possível devolver a pauta à fila.', result.issues),
    };
  }
  revalidatePath(queuePath(siteId));
  return { ok: true, message: 'A pauta voltou a aguardar na fila.' };
}

/** Descarta a pauta parada. */
export async function discardBriefAction(siteId: string, briefId: number): Promise<ActionResult> {
  const result = await inTransaction((tx, actor) => discardBrief(tx, actor, siteId, briefId));
  if (result === null) return { ok: false, message: NO_SESSION };
  if (!result.ok) {
    return { ok: false, message: firstIssue('Não foi possível descartar a pauta.', result.issues) };
  }
  revalidatePath(queuePath(siteId));
  return { ok: true, message: 'Pauta descartada.' };
}

/** Grava a nova ordem das pautas que aguardam (a fila inteira delas). */
export async function reorderBriefsAction(
  siteId: string,
  briefIds: readonly number[],
): Promise<ActionResult> {
  const result = await inTransaction((tx, actor) => reorderBriefs(tx, actor, siteId, briefIds));
  if (result === null) return { ok: false, message: NO_SESSION };
  if (!result.ok) {
    return { ok: false, message: firstIssue('Não foi possível mudar a ordem.', result.issues) };
  }
  revalidatePath(queuePath(siteId));
  return { ok: true, message: 'Ordem da fila salva.' };
}

function attachmentInput(value: unknown): BriefAttachmentInput {
  const record = (value ?? {}) as Partial<Record<keyof BriefAttachmentInput, unknown>>;
  return { kind: record.kind, value: record.value, fileName: record.fileName };
}

/** Acrescenta à pauta que aguarda uma anotação, um link ou um texto de referência (de arquivo ou não). */
export async function addBriefAttachmentAction(
  siteId: string,
  briefId: number,
  value: unknown,
): Promise<EntityFormResult> {
  const result = await inTransaction((tx, actor) =>
    addBriefAttachment(tx, actor, siteId, briefId, attachmentInput(value)),
  );
  if (result === null) return { ok: false, message: NO_SESSION, issues: [] };
  if (!result.ok) return refused('Não foi possível acrescentar o anexo.', result.issues);
  revalidatePath(briefPath(siteId, briefId));
  return { ok: true, message: 'Anexo acrescentado.' };
}

/** Remove um anexo da pauta que aguarda. */
export async function removeBriefAttachmentAction(
  siteId: string,
  briefId: number,
  attachmentId: number,
): Promise<ActionResult> {
  const result = await inTransaction((tx, actor) =>
    removeBriefAttachment(tx, actor, siteId, briefId, attachmentId),
  );
  if (result === null) return { ok: false, message: NO_SESSION };
  if (!result.ok) {
    return { ok: false, message: firstIssue('Não foi possível remover o anexo.', result.issues) };
  }
  revalidatePath(briefPath(siteId, briefId));
  return { ok: true, message: 'Anexo removido.' };
}

/** Motor e pipeline do disparo; `produce` nulo sem endereço ou credencial do motor. */
function dispatchOptions(): DispatchOptions {
  const {
    GENERATOR_SERVICE_URL: baseUrl,
    GENERATOR_SERVICE_TOKEN: token,
    GENERATOR_ARTICLE_PIPELINE: pipelineId,
  } = getEnv();
  return {
    produce:
      baseUrl === undefined || token === undefined
        ? null
        : (request) => produceArticle({ baseUrl, token }, request),
    pipelineId,
  };
}

// Disparo avulso (workspace#170, R4): fora da rodada diária, sem conferir a pausa nem o teto da
// fila de revisão (a tela só avisa do teto). Permissão, pauta que já não aguarda e motor ausente
// ou com falha ficam no domínio (`dispatchBrief`), que não grava nada quando recusa.

/** Dispara agora a produção de uma pauta que aguarda. */
export async function produceBriefAction(siteId: string, briefId: number): Promise<ActionResult> {
  const options = dispatchOptions();
  const result = await inTransaction((tx, actor) =>
    dispatchBrief(tx, actor, siteId, briefId, options),
  );
  if (result === null) return { ok: false, message: NO_SESSION };
  if (!result.ok) {
    return {
      ok: false,
      message: firstIssue('Não foi possível disparar a produção.', result.issues),
    };
  }
  revalidatePath(queuePath(siteId));
  return { ok: true, message: 'Produção da pauta disparada.' };
}

/**
 * Cadastra a pauta do tema novo e a dispara ("Produzir tema novo"). Duas transações: a pauta
 * fica cadastrada mesmo se o disparo for recusado, e segue aguardando na fila; aí a resposta
 * leva `created`, e o diálogo fecha com o motivo junto da fila.
 */
export async function produceNewBriefAction(
  siteId: string,
  value: unknown,
): Promise<NewBriefProductionResult> {
  const created = await inTransaction((tx, actor) =>
    createBrief(tx, actor, siteId, briefInput(value)),
  );
  if (created === null) return { ok: false, message: NO_SESSION, issues: [] };
  if (!created.ok) return refused('Não foi possível cadastrar a pauta.', created.issues);
  revalidatePath(queuePath(siteId));

  const options = dispatchOptions();
  const dispatched = await inTransaction((tx, actor) =>
    dispatchBrief(tx, actor, siteId, created.value.id, options),
  );
  if (dispatched === null || !dispatched.ok) {
    const reason =
      dispatched === null
        ? NO_SESSION
        : firstIssue('Não foi possível disparar a produção.', dispatched.issues);
    return {
      ok: false,
      created: true,
      message: `A pauta foi cadastrada e continua aguardando na fila, mas a produção não foi disparada: ${reason}`,
      issues: [],
    };
  }
  return { ok: true, message: 'Pauta cadastrada e produção disparada.' };
}
