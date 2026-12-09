import type { Issue, Result } from '@orakel/content-model';
import { SUGGESTIONS_MAX_COUNT } from '@orakel/generator-contract';
import type { ProductionStopReason } from '@orakel/generator-contract';
import { and, asc, eq, isNull, max } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { authors, briefs, sites } from '../../db/schema/index.ts';
import { requireRole, type Actor } from '../access/rbac.ts';

// Fila de pautas do site (workspace#169, R1 e R2): tema e autor, na ordem definida pela
// pessoa. Não vai para o site: gravar não registra mudança pendente. Ver exige `site.read`;
// gravar, `content.write`. Só a pauta que aguarda (sem produção e não descartada) pode ser
// editada, excluída ou reordenada; só a parada pode voltar a aguardar ou ser descartada
// (workspace#174, R4). As gravações travam a linha do site, para criar e
// reordenar ao mesmo tempo não se atropelarem.

export type BriefOutcome = 'completed' | 'stopped';

export type Brief = {
  id: number;
  topic: string;
  authorId: number;
  /** Id da produção no motor, depois do disparo. */
  productionId: string | null;
  outcome: BriefOutcome | null;
  /** Motivo da parada, gravado com o desfecho `stopped`. */
  stopReason: ProductionStopReason | null;
  /** Conteúdo entregue à revisão pela produção. */
  contentId: number | null;
  discardedAt: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
};

export type BriefInput = { topic: unknown; authorId: unknown };

/** Colunas de `Brief`, para quem lê ou grava a pauta fora deste módulo. */
export const BRIEF_COLUMNS = {
  id: briefs.id,
  topic: briefs.topic,
  authorId: briefs.authorId,
  productionId: briefs.productionId,
  outcome: briefs.outcome,
  stopReason: briefs.stopReason,
  contentId: briefs.contentId,
  discardedAt: briefs.discardedAt,
  createdBy: briefs.createdBy,
  createdAt: briefs.createdAt,
  updatedAt: briefs.updatedAt,
};

/** A pauta aguarda enquanto não tem produção nem descarte. */
export function isWaiting(brief: Pick<Brief, 'productionId' | 'discardedAt'>): boolean {
  return brief.productionId === null && brief.discardedAt === null;
}

/** Pautas do site, na ordem da fila. */
export async function listBriefs(
  db: Executor,
  actor: Actor,
  siteId: string,
): Promise<Result<Brief[]>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  const rows = await db
    .select(BRIEF_COLUMNS)
    .from(briefs)
    .where(eq(briefs.siteId, siteId))
    .orderBy(asc(briefs.position), asc(briefs.id));
  return { ok: true, value: rows };
}

/** Cria a pauta no fim da fila do site. */
export async function createBrief(
  tx: Executor,
  actor: Actor,
  siteId: string,
  input: BriefInput,
): Promise<Result<Brief>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;
  const parsed = parseInput(input);
  if (!parsed.ok) return parsed;

  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const author = await checkAuthor(tx, siteId, parsed.value.authorId);
  if (!author.ok) return author;

  const [last] = await tx
    .select({ position: max(briefs.position) })
    .from(briefs)
    .where(eq(briefs.siteId, siteId));
  const [row] = await tx
    .insert(briefs)
    .values({
      siteId,
      ...parsed.value,
      position: (last?.position ?? -1) + 1,
      createdBy: actor.email,
    })
    .returning(BRIEF_COLUMNS);
  if (row === undefined) throw new Error('Falha ao criar a pauta');
  return { ok: true, value: row };
}

/** Lote de sugestões aprovadas (workspace#169, R3): os temas marcados e o autor de todos. */
export type BriefBatchInput = { topics: unknown; authorId: unknown };

/**
 * Temas das pautas não descartadas do site, na ordem da fila, inclusive as já entregues (o
 * artigo em revisão ainda não está no publicado): o que a receita de sugestões não pode repetir.
 */
export async function activeBriefTopics(
  db: Executor,
  actor: Actor,
  siteId: string,
): Promise<Result<string[]>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  const rows = await db
    .select({ topic: briefs.topic })
    .from(briefs)
    .where(and(eq(briefs.siteId, siteId), isNull(briefs.discardedAt)))
    .orderBy(asc(briefs.position), asc(briefs.id));
  return { ok: true, value: rows.map((row) => row.topic) };
}

/**
 * Cria as pautas do lote no fim da fila, na ordem recebida e com o mesmo autor, numa gravação
 * só: qualquer recusa (lista vazia ou grande demais, tema vazio, autor de outro site) recusa o
 * lote inteiro.
 */
export async function createBriefs(
  tx: Executor,
  actor: Actor,
  siteId: string,
  input: BriefBatchInput,
): Promise<Result<Brief[]>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;
  const parsed = parseBatch(input);
  if (!parsed.ok) return parsed;
  const { topics, authorId } = parsed.value;

  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const author = await checkAuthor(tx, siteId, authorId);
  if (!author.ok) return author;

  const [last] = await tx
    .select({ position: max(briefs.position) })
    .from(briefs)
    .where(eq(briefs.siteId, siteId));
  const first = (last?.position ?? -1) + 1;
  const rows = await tx
    .insert(briefs)
    .values(
      topics.map((topic, index) => ({
        siteId,
        topic,
        authorId,
        position: first + index,
        createdBy: actor.email,
      })),
    )
    .returning(BRIEF_COLUMNS);
  return { ok: true, value: rows.sort((a, b) => a.id - b.id) };
}

/** Troca tema e autor de uma pauta que aguarda. */
export async function updateBrief(
  tx: Executor,
  actor: Actor,
  siteId: string,
  briefId: number,
  input: BriefInput,
): Promise<Result<Brief>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;
  const parsed = parseInput(input);
  if (!parsed.ok) return parsed;

  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const current = await waitingBrief(tx, siteId, briefId);
  if (!current.ok) return current;
  const author = await checkAuthor(tx, siteId, parsed.value.authorId);
  if (!author.ok) return author;

  const [row] = await tx
    .update(briefs)
    .set({ ...parsed.value, updatedAt: new Date() })
    .where(eq(briefs.id, briefId))
    .returning(BRIEF_COLUMNS);
  if (row === undefined) throw new Error('Falha ao editar a pauta');
  return { ok: true, value: row };
}

/** Exclui uma pauta que aguarda. */
export async function deleteBrief(
  tx: Executor,
  actor: Actor,
  siteId: string,
  briefId: number,
): Promise<Result<void>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;

  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const current = await waitingBrief(tx, siteId, briefId);
  if (!current.ok) return current;
  await tx.delete(briefs).where(eq(briefs.id, briefId));
  return { ok: true, value: undefined };
}

/**
 * Devolve a pauta parada à fila, na mesma posição, sem a produção anterior: volta a aguardar e
 * a próxima produção recomeça do zero. Nada é pedido ao motor aqui (workspace#174, R4).
 */
export async function retryBrief(
  tx: Executor,
  actor: Actor,
  siteId: string,
  briefId: number,
): Promise<Result<void>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;

  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const current = await stoppedBrief(tx, siteId, briefId);
  if (!current.ok) return current;
  // Os checks do banco exigem limpar produção, desfecho e motivo juntos.
  await tx
    .update(briefs)
    .set({
      productionId: null,
      outcome: null,
      stopReason: null,
      contentId: null,
      updatedAt: new Date(),
    })
    .where(eq(briefs.id, briefId));
  return { ok: true, value: undefined };
}

/** Descarta a pauta parada: sai da rodada diária e continua listada (workspace#174, R4). */
export async function discardBrief(
  tx: Executor,
  actor: Actor,
  siteId: string,
  briefId: number,
): Promise<Result<void>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;

  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const current = await stoppedBrief(tx, siteId, briefId);
  if (!current.ok) return current;
  const now = new Date();
  await tx.update(briefs).set({ discardedAt: now, updatedAt: now }).where(eq(briefs.id, briefId));
  return { ok: true, value: undefined };
}

/**
 * Muda a ordem das pautas que aguardam. Recebe a fila inteira delas, na nova ordem: lista com
 * pauta a mais, a menos, repetida ou que já não aguarda é recusada, para quem reordena sobre
 * uma fila velha ver o erro em vez de aplicar uma ordem que não viu. As pautas que aguardam
 * passam a ocupar, na nova ordem, as mesmas posições que ocupavam; as demais não se movem.
 */
export async function reorderBriefs(
  tx: Executor,
  actor: Actor,
  siteId: string,
  briefIds: readonly number[],
): Promise<Result<void>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;

  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const waiting = await tx
    .select({ id: briefs.id, position: briefs.position })
    .from(briefs)
    .where(and(eq(briefs.siteId, siteId), isNull(briefs.productionId), isNull(briefs.discardedAt)))
    .orderBy(asc(briefs.position), asc(briefs.id));

  const waitingIds = new Set(waiting.map((brief) => brief.id));
  const sameQueue =
    briefIds.length === waiting.length &&
    new Set(briefIds).size === briefIds.length &&
    briefIds.every((id) => waitingIds.has(id));
  if (!sameQueue) {
    return {
      ok: false,
      issues: [
        {
          code: 'brief.stale_order',
          message: 'A fila mudou: recarregue e ordene de novo as pautas que aguardam',
          path: ['briefIds'],
        },
      ],
    };
  }

  // As posições das que aguardam, em ordem; a nova fila as ocupa na mesma sequência.
  const slots = waiting.map((brief) => brief.position);
  const updatedAt = new Date();
  for (const [index, id] of briefIds.entries()) {
    const position = slots[index] ?? index;
    const before = waiting.find((brief) => brief.id === id);
    if (before?.position === position) continue;
    await tx.update(briefs).set({ position, updatedAt }).where(eq(briefs.id, id));
  }
  return { ok: true, value: undefined };
}

function parseInput(input: BriefInput): Result<{ topic: string; authorId: number }> {
  const issues: Issue[] = [];
  const topic = typeof input.topic === 'string' ? input.topic.trim() : '';
  if (topic === '') {
    issues.push({ code: 'brief.topic_required', message: 'Informe o tema', path: ['topic'] });
  }
  const authorId = parseAuthorId(input.authorId);
  if (authorId === undefined) issues.push(AUTHOR_REQUIRED);
  if (issues.length > 0 || authorId === undefined) return { ok: false, issues };
  return { ok: true, value: { topic, authorId } };
}

const AUTHOR_REQUIRED: Issue = {
  code: 'brief.author_required',
  message: 'Escolha o autor',
  path: ['authorId'],
};

function parseAuthorId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function parseBatch(input: BriefBatchInput): Result<{ topics: string[]; authorId: number }> {
  const issues: Issue[] = [];
  const list: unknown[] = Array.isArray(input.topics) ? input.topics : [];
  const topics = list.map((topic) => (typeof topic === 'string' ? topic.trim() : ''));
  if (topics.length === 0) {
    issues.push({
      code: 'brief.topics_required',
      message: 'Marque ao menos uma sugestão',
      path: ['topics'],
    });
  } else if (topics.length > SUGGESTIONS_MAX_COUNT) {
    issues.push({
      code: 'brief.topics_too_many',
      message: `Aprove no máximo ${String(SUGGESTIONS_MAX_COUNT)} sugestões de uma vez`,
      path: ['topics'],
    });
  } else if (topics.some((topic) => topic === '')) {
    issues.push({ code: 'brief.topic_required', message: 'Informe o tema', path: ['topics'] });
  }
  const authorId = parseAuthorId(input.authorId);
  if (authorId === undefined) issues.push(AUTHOR_REQUIRED);
  if (issues.length > 0 || authorId === undefined) return { ok: false, issues };
  return { ok: true, value: { topics, authorId } };
}

/** Confirma que o site existe e trava a linha dele até o fim da transação. */
export async function lockSite(tx: Executor, siteId: string): Promise<Result<void>> {
  const [site] = await tx
    .select({ id: sites.id })
    .from(sites)
    .where(eq(sites.id, siteId))
    .for('update');
  if (site === undefined) {
    return {
      ok: false,
      issues: [{ code: 'site.not_found', message: `Site ${siteId} não encontrado`, path: [] }],
    };
  }
  return { ok: true, value: undefined };
}

async function checkAuthor(tx: Executor, siteId: string, authorId: number): Promise<Result<void>> {
  const [author] = await tx
    .select({ id: authors.id })
    .from(authors)
    .where(and(eq(authors.siteId, siteId), eq(authors.id, authorId)));
  if (author === undefined) {
    return {
      ok: false,
      issues: [
        {
          code: 'brief.author_not_found',
          message: 'O autor não existe neste site',
          path: ['authorId'],
        },
      ],
    };
  }
  return { ok: true, value: undefined };
}

/** A pauta do site, se ainda aguarda; senão, o motivo da recusa. */
export async function waitingBrief(
  tx: Executor,
  siteId: string,
  briefId: number,
): Promise<Result<void>> {
  const [brief] = await tx
    .select({ productionId: briefs.productionId, discardedAt: briefs.discardedAt })
    .from(briefs)
    .where(and(eq(briefs.siteId, siteId), eq(briefs.id, briefId)));
  if (brief === undefined) {
    return {
      ok: false,
      issues: [{ code: 'brief.not_found', message: `Pauta ${briefId} não encontrada`, path: [] }],
    };
  }
  if (!isWaiting(brief)) {
    return {
      ok: false,
      issues: [
        {
          code: 'brief.not_waiting',
          message: 'A pauta já entrou em produção ou foi descartada',
          path: [],
        },
      ],
    };
  }
  return { ok: true, value: undefined };
}

/**
 * A pauta do site, se está parada (desfecho `stopped` gravado e sem descarte); senão, o motivo
 * da recusa. Só o desfecho gravado conta: a fila o grava ao ler o andamento do motor.
 */
async function stoppedBrief(tx: Executor, siteId: string, briefId: number): Promise<Result<void>> {
  const [brief] = await tx
    .select({ outcome: briefs.outcome, discardedAt: briefs.discardedAt })
    .from(briefs)
    .where(and(eq(briefs.siteId, siteId), eq(briefs.id, briefId)));
  if (brief === undefined) {
    return {
      ok: false,
      issues: [{ code: 'brief.not_found', message: `Pauta ${briefId} não encontrada`, path: [] }],
    };
  }
  if (brief.outcome !== 'stopped' || brief.discardedAt !== null) {
    return {
      ok: false,
      issues: [{ code: 'brief.not_stopped', message: 'A pauta não está parada', path: [] }],
    };
  }
  return { ok: true, value: undefined };
}
