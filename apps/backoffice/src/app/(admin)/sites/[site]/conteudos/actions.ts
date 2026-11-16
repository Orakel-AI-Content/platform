'use server';

import type { Issue } from '@orakel/content-model';
import { revalidatePath } from 'next/cache';

import { currentActor } from '@/auth/request-actor.ts';
import type { ContentFormResult } from '@/components/contents/contentEditorValues.ts';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import { getDb } from '@/db/client.ts';
import {
  createAndSubmit,
  createContent,
  listContentVersions,
  submitForReview,
  updateAndSubmit,
  updateContent,
  type ContentEdit,
} from '@/domain/content/contents.ts';
import {
  createAndPublish,
  updateAndPublish,
  type DirectPublication,
} from '@/domain/publications/direct.ts';
import { PUBLISH_DAY_TIME_ZONE, publishVersion } from '@/domain/publications/publish.ts';
import { cancelScheduledPublication, schedulePublication } from '@/domain/publications/schedule.ts';
import { unpublishContent, unpublishContents } from '@/domain/publications/unpublish.ts';
import { resourcesFor } from '@/domain/sites/sites.ts';
import { formatDateTime } from '@/components/shared/siteLabels.ts';

import { noSession, refused } from '../content-form-result.ts';

// Ações do editor de conteúdo: permissão, validação e o `n` dos blocos ficam no domínio; a
// validação usa os recursos da release do site (`resourcesFor`).

/** Cria o conteúdo com a versão 1 em rascunho. */
export async function createContentAction(
  siteId: string,
  input: ContentEdit,
): Promise<ContentFormResult> {
  const actor = await currentActor();
  if (!actor.ok) return noSession;
  const result = await getDb().db.transaction(async (tx) =>
    createContent(tx, actor.value, siteId, input, { resources: await resourcesFor(tx, siteId) }),
  );
  if (!result.ok) return refused(result.issues);
  revalidatePath(`/sites/${siteId}/conteudos`);
  return { ok: true, message: 'Conteúdo criado.', id: result.value.id };
}

/**
 * Grava a versão N+1 do conteúdo em rascunho e a devolve relida do servidor: o editor
 * continua nela (#109), com os `n` que o servidor deu aos blocos novos. Sem alteração, o
 * domínio não grava nada (#523): a resposta é sucesso, com a versão atual.
 */
export async function updateContentAction(
  siteId: string,
  contentId: number,
  input: ContentEdit,
): Promise<ContentFormResult> {
  const actor = await currentActor();
  if (!actor.ok) return noSession;
  const { db } = getDb();
  const result = await db.transaction(async (tx) =>
    updateContent(tx, actor.value, siteId, contentId, input, await resourcesFor(tx, siteId)),
  );
  if (!result.ok) return refused(result.issues);
  const { version, created } = result.value;
  if (created) {
    revalidatePath(`/sites/${siteId}/conteudos`);
    revalidatePath(`/sites/${siteId}/conteudos/${contentId}`);
  }
  const versions = await listContentVersions(db, actor.value, siteId, contentId);
  const saved = versions.ok ? versions.value.find((v) => v.version === version)?.data : undefined;
  const message = created
    ? `Versão ${version} salva.`
    : `Nenhuma alteração; a versão ${version} continua a mais recente.`;
  return { ok: true, message, id: contentId, saved };
}

/** O status mudou: aparece no conteúdo, na lista e na revisão. */
function revalidateContentAndReview(siteId: string, contentId: number): void {
  revalidatePath(`/sites/${siteId}/conteudos`);
  revalidatePath(`/sites/${siteId}/conteudos/${contentId}`);
  revalidatePath(`/sites/${siteId}/revisao`);
}

/**
 * Salvar e enviar na criação (#778): a versão 1 nasce e vai para revisão na mesma transação
 * (`createAndSubmit`). A recusa volta no formato de `createContentAction`.
 */
export async function createAndSubmitContentAction(
  siteId: string,
  input: ContentEdit,
): Promise<ContentFormResult> {
  const actor = await currentActor();
  if (!actor.ok) return noSession;
  const result = await getDb().db.transaction(async (tx) =>
    createAndSubmit(tx, actor.value, siteId, input, await resourcesFor(tx, siteId)),
  );
  if (!result.ok) return refused(result.issues);
  revalidateContentAndReview(siteId, result.value.id);
  return { ok: true, message: 'Conteúdo criado e enviado para revisão.', id: result.value.id };
}

/**
 * Salvar e enviar na edição (#778): grava a N+1 e a envia na mesma transação
 * (`updateAndSubmit`); sem alteração, só envia a mais recente. Devolve a versão enviada relida
 * do servidor, como `updateContentAction`.
 */
export async function updateAndSubmitContentAction(
  siteId: string,
  contentId: number,
  input: ContentEdit,
): Promise<ContentFormResult> {
  const actor = await currentActor();
  if (!actor.ok) return noSession;
  const { db } = getDb();
  const result = await db.transaction(async (tx) =>
    updateAndSubmit(tx, actor.value, siteId, contentId, input, await resourcesFor(tx, siteId)),
  );
  if (!result.ok) return refused(result.issues);
  const { version, created } = result.value;
  revalidateContentAndReview(siteId, contentId);
  const versions = await listContentVersions(db, actor.value, siteId, contentId);
  const saved = versions.ok ? versions.value.find((v) => v.version === version)?.data : undefined;
  const message = created
    ? `Versão ${version} salva e enviada para revisão.`
    : `Nenhuma alteração; a versão ${version} foi enviada para revisão.`;
  return { ok: true, message, id: contentId, saved };
}

/**
 * O desfecho da publicação direta no toast: no ar, ou agendada na próxima vaga quando o limite
 * diário do site já foi atingido (o horário em São Paulo, o dia do limite).
 */
function directMessage(published: DirectPublication): string {
  const saved = published.created
    ? `Versão ${published.version} salva e `
    : `Versão ${published.version} `;
  if (published.outcome === 'published') return `${saved}publicada.`;
  return `${saved}agendada para ${formatDateTime(published.at, PUBLISH_DAY_TIME_ZONE)}: o limite diário de publicações do site já foi atingido.`;
}

/**
 * Salvar e publicar na criação (ADR 0025): a versão 1 nasce e vai ao ar sem revisão, na mesma
 * transação (`createAndPublish`); com o limite diário atingido, é agendada na próxima vaga.
 */
export async function createAndPublishContentAction(
  siteId: string,
  input: ContentEdit,
): Promise<ContentFormResult> {
  const actor = await currentActor();
  if (!actor.ok) return noSession;
  const result = await getDb().db.transaction(async (tx) =>
    createAndPublish(tx, actor.value, siteId, input, await resourcesFor(tx, siteId)),
  );
  if (!result.ok) return refused(result.issues);
  revalidateContentAndReview(siteId, result.value.id);
  return { ok: true, message: directMessage(result.value), id: result.value.id };
}

/**
 * Salvar e publicar na edição (ADR 0025): grava a N+1 e a publica sem revisão
 * (`updateAndPublish`); sem alteração, publica a mais recente, se ainda não foi ao ar.
 */
export async function updateAndPublishContentAction(
  siteId: string,
  contentId: number,
  input: ContentEdit,
): Promise<ContentFormResult> {
  const actor = await currentActor();
  if (!actor.ok) return noSession;
  const result = await getDb().db.transaction(async (tx) =>
    updateAndPublish(tx, actor.value, siteId, contentId, input, await resourcesFor(tx, siteId)),
  );
  if (!result.ok) return refused(result.issues);
  revalidateContentAndReview(siteId, contentId);
  return { ok: true, message: directMessage(result.value), id: contentId };
}

/** Envia a versão mais recente (em rascunho) para revisão; a regra é do domínio. */
export async function submitForReviewAction(
  siteId: string,
  contentId: number,
): Promise<ActionResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: noSession.message };
  const result = await getDb().db.transaction((tx) =>
    submitForReview(tx, actor.value, siteId, contentId),
  );
  return translated(siteId, contentId, result, 'Enviado para revisão.');
}

/**
 * O `Result` do domínio no retorno padrão das ações: a recusa junta as mensagens, para o Alert;
 * o sucesso revalida o conteúdo, a lista e a revisão, onde o status aparece.
 */
function translated(
  siteId: string,
  contentId: number,
  result: { ok: true } | { ok: false; issues: readonly Issue[] },
  message: string,
): ActionResult {
  if (!result.ok) {
    return { ok: false, message: result.issues.map((issue) => issue.message).join(' ') };
  }
  revalidateContentAndReview(siteId, contentId);
  return { ok: true, message };
}

/** Publica a versão aprovada agora; o limite diário e a permissão são do domínio (#492). */
export async function publishVersionAction(
  siteId: string,
  contentId: number,
  version: number,
): Promise<ActionResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: noSession.message };
  const result = await getDb().db.transaction((tx) =>
    publishVersion(tx, actor.value, siteId, contentId, version),
  );
  return translated(siteId, contentId, result, 'Publicado.');
}

/**
 * Agenda a versão aprovada para o instante `at` (ISO, escolhido em `America/Sao_Paulo` na
 * tela); o domínio recusa o horário que não está no futuro.
 */
export async function schedulePublicationAction(
  siteId: string,
  contentId: number,
  version: number,
  at: string,
): Promise<ActionResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: noSession.message };
  const result = await getDb().db.transaction((tx) =>
    schedulePublication(tx, actor.value, siteId, contentId, version, new Date(at)),
  );
  return translated(siteId, contentId, result, 'Publicação agendada.');
}

/** Cancela o agendamento: a versão volta a aprovado e a vaga do dia é liberada. */
export async function cancelScheduledPublicationAction(
  siteId: string,
  contentId: number,
  version: number,
): Promise<ActionResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: noSession.message };
  const result = await getDb().db.transaction((tx) =>
    cancelScheduledPublication(tx, actor.value, siteId, contentId, version),
  );
  return translated(siteId, contentId, result, 'Agendamento cancelado.');
}

/**
 * Tira do ar o conteúdo (#494): com `to`, grava o 301 do caminho dele para o do destino; sem,
 * o endereço passa a responder 404. Permissão, "não está no ar" e destino inválido são do
 * domínio (`unpublishContent`) e voltam como a recusa do Alert.
 */
export async function unpublishContentAction(
  siteId: string,
  contentId: number,
  to?: number,
): Promise<ActionResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: noSession.message };
  const result = await getDb().db.transaction((tx) =>
    unpublishContent(tx, actor.value, siteId, contentId, to === undefined ? {} : { to }),
  );
  if (!result.ok) {
    return { ok: false, message: result.issues.map((issue) => issue.message).join(' ') };
  }
  revalidatePath(`/sites/${siteId}`);
  revalidatePath(`/sites/${siteId}/conteudos`);
  revalidatePath(`/sites/${siteId}/conteudos/${contentId}`);
  return {
    ok: true,
    message: to === undefined ? 'Conteúdo despublicado.' : 'Conteúdo despublicado, com o 301.',
  };
}

const count = new Intl.NumberFormat('pt-BR');

/**
 * Despublicação em massa (#495): tira do ar os conteúdos escolhidos na lista, sem 301, e
 * declara a massa no site, para a trava do próximo build não abortar a queda de páginas. Tudo
 * ou nada no domínio (`unpublishContents`): a recusa de um volta como a mensagem do Alert.
 */
export async function unpublishContentsAction(
  siteId: string,
  contentIds: number[],
): Promise<ActionResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: noSession.message };
  const result = await getDb().db.transaction((tx) =>
    unpublishContents(tx, actor.value, siteId, contentIds),
  );
  if (!result.ok) {
    return { ok: false, message: result.issues.map((issue) => issue.message).join(' ') };
  }
  revalidatePath(`/sites/${siteId}`);
  revalidatePath(`/sites/${siteId}/conteudos`);
  const total = result.value.unpublished.length;
  return {
    ok: true,
    message:
      total === 1
        ? '1 conteúdo despublicado; a trava fica liberada no próximo build.'
        : `${count.format(total)} conteúdos despublicados; a trava fica liberada no próximo build.`,
  };
}
