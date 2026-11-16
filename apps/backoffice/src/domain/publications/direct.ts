import type { Issue, Result } from '@orakel/content-model';
import { RESOURCES, type Resources } from '@orakel/content-model/v1';
import { and, desc, eq } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { contents, contentVersions } from '../../db/schema/index.ts';
import { requireRole, type Actor } from '../access/rbac.ts';
import {
  createContent,
  updateContent,
  validateContentData,
  type ContentEdit,
} from '../content/contents.ts';
import { publishNowOrNextSlot, type PublicationOutcome } from './overflow.ts';

/**
 * Status da versão mais recente que a publicação direta aceita (ADR 0025): o que ainda não
 * foi ao ar nem tem horário marcado. Publicada, agendada, despublicada ou substituída fica de
 * fora: não há o que publicar sem uma versão nova.
 */
const DIRECT_STATUSES: readonly string[] = ['rascunho', 'em_revisao', 'aprovado'];

/** Desfecho da publicação direta: a versão publicada (ou agendada) e se ela nasceu agora. */
export type DirectPublication = PublicationOutcome & {
  id: number;
  version: number;
  created: boolean;
};

/** Interrompe o savepoint quando um passo é recusado: desfaz também a versão gravada. */
class DirectAborted extends Error {
  readonly issues: Issue[];

  constructor(issues: Issue[]) {
    super('Publicação direta interrompida');
    this.issues = issues;
  }
}

/** Exige quem edita e publica: hoje, só o `admin` (RN-GEN-02: o gerador nunca publica). */
function checkDirect(actor: Actor): Result<void> {
  const write = requireRole(actor, 'content.write');
  if (!write.ok) return write;
  return requireRole(actor, 'content.publish');
}

/**
 * Publica a versão mais recente sem revisão: trava o conteúdo, confere o status
 * (`DIRECT_STATUSES`) e a validação pela release do site, leva a versão a `aprovado` sem linha
 * em `reviews` (não houve revisão) e publica agora ou na próxima vaga do limite diário
 * (`publishNowOrNextSlot`).
 */
async function publishLatest(
  tx: Executor,
  actor: Actor,
  siteId: string,
  contentId: number,
  resources: Resources,
  now: Date,
): Promise<Result<PublicationOutcome & { version: number }>> {
  await tx
    .select({ id: contents.id })
    .from(contents)
    .where(and(eq(contents.siteId, siteId), eq(contents.id, contentId)))
    .for('update');
  const [latest] = await tx
    .select({
      version: contentVersions.version,
      status: contentVersions.status,
      data: contentVersions.data,
    })
    .from(contentVersions)
    .where(and(eq(contentVersions.siteId, siteId), eq(contentVersions.contentId, contentId)))
    .orderBy(desc(contentVersions.version))
    .limit(1);
  if (latest === undefined) {
    return {
      ok: false,
      issues: [
        {
          code: 'content.not_found',
          message: `Conteúdo ${contentId} não encontrado no site ${siteId}`,
          path: [],
        },
      ],
    };
  }
  if (!DIRECT_STATUSES.includes(latest.status)) {
    return {
      ok: false,
      issues: [
        {
          code: 'publication.nothing_to_publish',
          message: `Nada a publicar: a versão ${latest.version} está ${latest.status}. Altere o conteúdo para gravar uma versão nova.`,
          path: [],
        },
      ],
    };
  }
  const valid = await validateContentData(tx, siteId, contentId, latest.data, resources);
  if (!valid.ok) return valid;

  if (latest.status !== 'aprovado') {
    await tx
      .update(contentVersions)
      .set({ status: 'aprovado' })
      .where(
        and(
          eq(contentVersions.siteId, siteId),
          eq(contentVersions.contentId, contentId),
          eq(contentVersions.version, latest.version),
        ),
      );
  }
  const published = await publishNowOrNextSlot(tx, actor, siteId, contentId, latest.version, now);
  if (!published.ok) return published;
  return { ok: true, value: { ...published.value, version: latest.version } };
}

/**
 * Grava (`write`) e publica sem revisão, num savepoint: qualquer recusa desfaz tudo, inclusive
 * a versão gravada, e volta como `Result`. O chamador confirma a transação mesmo com `ok: false`.
 */
async function writeThenPublish(
  tx: Executor,
  actor: Actor,
  siteId: string,
  resources: Resources,
  now: Date,
  write: (savepoint: Executor) => Promise<Result<{ id: number; created: boolean }>>,
): Promise<Result<DirectPublication>> {
  const allowed = checkDirect(actor);
  if (!allowed.ok) return allowed;
  try {
    return await tx.transaction(async (savepoint) => {
      const written = await write(savepoint);
      if (!written.ok) throw new DirectAborted(written.issues);
      const { id, created } = written.value;
      const published = await publishLatest(savepoint, actor, siteId, id, resources, now);
      if (!published.ok) throw new DirectAborted(published.issues);
      return { ok: true as const, value: { ...published.value, id, created } };
    });
  } catch (error) {
    if (error instanceof DirectAborted) return { ok: false, issues: error.issues };
    throw error;
  }
}

/**
 * Salvar e publicar na criação (ADR 0025): grava a versão 1 com `createContent` e a publica
 * sem revisão, agora ou na próxima vaga do limite diário. Exige `content.write` e
 * `content.publish`; qualquer recusa desfaz a criação.
 */
export async function createAndPublish(
  tx: Executor,
  actor: Actor,
  siteId: string,
  input: ContentEdit,
  resources: Resources = RESOURCES,
  options: { now?: Date } = {},
): Promise<Result<DirectPublication>> {
  return writeThenPublish(tx, actor, siteId, resources, options.now ?? new Date(), async (sp) => {
    const created = await createContent(sp, actor, siteId, input, { resources });
    return created.ok ? { ok: true, value: { id: created.value.id, created: true } } : created;
  });
}

/**
 * Salvar e publicar na edição (ADR 0025): grava a N+1 com `updateContent` e a publica sem
 * revisão, agora ou na próxima vaga do limite diário. Sem alteração, nada é gravado e vale a
 * versão mais recente, se ainda não foi ao ar (rascunho, em revisão ou aprovada). Exige
 * `content.write` e `content.publish`; qualquer recusa desfaz a gravação.
 */
export async function updateAndPublish(
  tx: Executor,
  actor: Actor,
  siteId: string,
  contentId: number,
  input: ContentEdit,
  resources: Resources = RESOURCES,
  options: { now?: Date } = {},
): Promise<Result<DirectPublication>> {
  return writeThenPublish(tx, actor, siteId, resources, options.now ?? new Date(), async (sp) => {
    const updated = await updateContent(sp, actor, siteId, contentId, input, resources);
    return updated.ok
      ? { ok: true, value: { id: contentId, created: updated.value.created } }
      : updated;
  });
}
