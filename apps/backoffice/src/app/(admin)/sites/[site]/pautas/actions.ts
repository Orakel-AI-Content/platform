'use server';

import type { Issue, Result } from '@orakel/content-model';
import { revalidatePath } from 'next/cache';

import { currentActor } from '@/auth/request-actor.ts';
import type { Actor } from '@/domain/access/rbac.ts';
import type { EntityFormResult } from '@/components/editorial/EntityForms';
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
  reorderBriefs,
  updateBrief,
  type BriefInput,
} from '@/domain/briefs/briefs.ts';

// Ações da tela Pautas (workspace#169, R1 e R2): permissão (content.write), tema vazio, autor de
// outro site, pauta que já não aguarda e fila velha ficam no domínio, numa transação; aqui só a
// tradução do Result, como em `geracao/actions.ts`. A fila não vai para o site: nada de mudança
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
