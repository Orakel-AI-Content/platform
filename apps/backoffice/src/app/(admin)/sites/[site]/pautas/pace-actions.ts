'use server';

import type { Issue, Result } from '@orakel/content-model';
import { revalidatePath } from 'next/cache';

import { currentActor } from '@/auth/request-actor.ts';
import type { EntityFormResult } from '@/components/editorial/EntityForms';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import { getDb, type Executor } from '@/db/client.ts';
import type { Actor } from '@/domain/access/rbac.ts';
import { savePace, setPaused, type PaceInput } from '@/domain/briefs/pace.ts';

// Cartão "Geração diária" da tela Pautas (workspace#170, R1 e R3): salvar quantidade e teto e
// pausar ou retomar só delegam ao domínio do ritmo, numa transação; permissão (content.write) e
// validação ficam lá. O ritmo não vai para o site: nada de mudança pendente. O `siteId` vem
// ligado pela página (`bind`), nunca do cliente.

const NO_SESSION = 'Sessão inválida; entre de novo.';

const queuePath = (siteId: string) => `/sites/${siteId}/pautas`;

async function inTransaction<T>(
  run: (tx: Executor, actor: Actor) => Promise<Result<T>>,
): Promise<Result<T> | null> {
  const actor = await currentActor();
  if (!actor.ok) return null;
  return getDb().db.transaction((tx) => run(tx, actor.value));
}

function paceInput(value: unknown): PaceInput {
  const record = (value ?? {}) as Partial<Record<keyof PaceInput, unknown>>;
  return { dailyCount: record.dailyCount, reviewQueueLimit: record.reviewQueueLimit };
}

function fieldIssues(issues: readonly Issue[]) {
  return issues.map((issue) => ({
    path: issue.path.map((key) => (typeof key === 'number' ? key : String(key))),
    message: issue.message,
  }));
}

/** Grava a quantidade diária e o teto da fila de revisão, mantendo a pausa. */
export async function savePaceAction(siteId: string, value: unknown): Promise<EntityFormResult> {
  const result = await inTransaction((tx, actor) => savePace(tx, actor, siteId, paceInput(value)));
  if (result === null) return { ok: false, message: NO_SESSION, issues: [] };
  if (!result.ok) {
    return {
      ok: false,
      message: 'Não foi possível salvar o ritmo.',
      issues: fieldIssues(result.issues),
    };
  }
  revalidatePath(queuePath(siteId));
  return { ok: true, message: 'Ritmo salvo.' };
}

/** Pausa (`true`) ou retoma (`false`) a geração diária do site. */
export async function setGenerationPausedAction(
  siteId: string,
  paused: boolean,
): Promise<ActionResult> {
  const result = await inTransaction((tx, actor) => setPaused(tx, actor, siteId, paused === true));
  if (result === null) return { ok: false, message: NO_SESSION };
  if (!result.ok) {
    return {
      ok: false,
      message:
        result.issues[0]?.message ??
        (paused ? 'Não foi possível pausar a geração.' : 'Não foi possível retomar a geração.'),
    };
  }
  revalidatePath(queuePath(siteId));
  return { ok: true, message: paused ? 'Geração diária pausada.' : 'Geração diária retomada.' };
}
