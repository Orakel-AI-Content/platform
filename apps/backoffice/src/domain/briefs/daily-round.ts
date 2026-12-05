import type { Result } from '@orakel/content-model';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';

import type { Db, Executor } from '../../db/client.ts';
import { briefs, generationRounds, sites } from '../../db/schema/index.ts';
import { requireRole, SYSTEM_ACTOR, type Actor } from '../access/rbac.ts';
import { listReviewQueue } from '../content/contents.ts';
import { dispatchBrief, type DispatchOptions } from './dispatch.ts';
import { getPace, type Pace } from './pace.ts';

// Rodada diária da geração (workspace#170, R2): uma vez por dia, para cada site, lê o ritmo na
// hora e decide. Geração pausada não dispara; fila de revisão no teto ou acima também não;
// fila de pautas vazia, nada a disparar; senão dispara as primeiras pautas que aguardam, na
// ordem da fila, até a quantidade diária (abaixo do teto, a quantidade inteira). Cada site
// grava o desfecho numa linha de `generation_rounds` (site e dia de São Paulo), reivindicada
// antes de disparar: a segunda rodada do mesmo dia encontra a linha e pula o site. Percorre
// todos os sites, qualquer que seja `sites.state`: a pausa da geração é a do ritmo. Um site
// que falha fecha a própria linha com `falha_motor` e não impede os demais.

/** Task do backoffice-worker que roda a geração diária, pelo cron. */
export const DAILY_GENERATION_TASK = 'daily-generation';

/** Fuso do dia da rodada: sempre o de São Paulo, igual para todos os sites. */
export const ROUND_TIME_ZONE = 'America/Sao_Paulo';

/** Desfecho fechado de um site; `em_andamento` só existe durante a rodada. */
export type RoundResult =
  'gerou' | 'pausada' | 'teto' | 'sem_pautas' | 'pautas_insuficientes' | 'falha_motor';

export type SiteRound =
  | {
      siteId: string;
      /** A rodada do dia já tinha passado por este site. */
      skipped: true;
    }
  | {
      siteId: string;
      skipped: false;
      result: RoundResult;
      dispatchedCount: number;
      failure: string | null;
    };

export type DailyRoundReport = {
  day: string;
  sites: SiteRound[];
  /** Erros inesperados (não recusas do motor), por site, para a task avisar. */
  errors: { siteId: string; error: unknown }[];
};

/** Rodada de um site como o cartão "Geração diária" a mostra; `em_andamento` enquanto dispara. */
export type LastRound = {
  /** Dia `AAAA-MM-DD` da rodada em America/Sao_Paulo. */
  day: string;
  result: RoundResult | 'em_andamento';
  dispatchedCount: number;
};

export type DailyRoundOptions = DispatchOptions & { now?: Date };

const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: ROUND_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Dia `AAAA-MM-DD` da rodada em America/Sao_Paulo. */
export function roundDay(now: Date): string {
  return localDay.format(now);
}

/** Antes de disparar: o desfecho que dispensa o disparo, ou quantas pautas pedir. */
export function planRound(
  pace: Pace,
  reviewQueueSize: number,
  waitingCount: number,
): { result: 'pausada' | 'teto' | 'sem_pautas' } | { dispatch: number } {
  if (pace.paused) return { result: 'pausada' };
  if (reviewQueueSize >= pace.reviewQueueLimit) return { result: 'teto' };
  if (waitingCount === 0) return { result: 'sem_pautas' };
  return { dispatch: pace.dailyCount };
}

/** Depois de disparar: falha vence; menos que a quantidade é falta de pautas. */
export function closeRound(
  target: number,
  dispatched: number,
  failure: string | null,
): 'gerou' | 'pautas_insuficientes' | 'falha_motor' {
  if (failure !== null) return 'falha_motor';
  return dispatched < target ? 'pautas_insuficientes' : 'gerou';
}

/** A rodada mais recente do site, ou `null` se nenhuma passou por ele. Exige `site.read`. */
export async function getLastRound(
  db: Executor,
  actor: Actor,
  siteId: string,
): Promise<Result<LastRound | null>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  const [row] = await db
    .select({
      day: generationRounds.day,
      result: generationRounds.result,
      dispatchedCount: generationRounds.dispatchedCount,
    })
    .from(generationRounds)
    .where(eq(generationRounds.siteId, siteId))
    .orderBy(desc(generationRounds.day))
    .limit(1);
  return { ok: true, value: row ?? null };
}

/** Roda a geração diária em todos os sites, em série. */
export async function runDailyRound(
  db: Db,
  { now = new Date(), ...dispatch }: DailyRoundOptions,
): Promise<DailyRoundReport> {
  const day = roundDay(now);
  const report: DailyRoundReport = { day, sites: [], errors: [] };
  const all = await db.select({ id: sites.id }).from(sites).orderBy(asc(sites.id));
  for (const { id: siteId } of all) {
    if (!(await claim(db, siteId, day))) {
      report.sites.push({ siteId, skipped: true });
      continue;
    }
    let dispatchedCount = 0;
    try {
      const outcome = await runSite(db, siteId, dispatch, () => dispatchedCount++);
      await close(db, siteId, day, { ...outcome, dispatchedCount });
      report.sites.push({ siteId, skipped: false, ...outcome, dispatchedCount });
    } catch (error) {
      const failure = error instanceof Error ? error.message : String(error);
      report.errors.push({ siteId, error });
      report.sites.push({
        siteId,
        skipped: false,
        result: 'falha_motor',
        dispatchedCount,
        failure,
      });
      await close(db, siteId, day, { result: 'falha_motor', dispatchedCount, failure }).catch(
        (closeError: unknown) => report.errors.push({ siteId, error: closeError }),
      );
    }
  }
  return report;
}

async function runSite(
  db: Db,
  siteId: string,
  options: DispatchOptions,
  onDispatched: () => void,
): Promise<{ result: RoundResult; failure: string | null }> {
  const pace = await getPace(db, SYSTEM_ACTOR, siteId);
  if (!pace.ok) throw new Error(pace.issues.map((i) => i.message).join('; '));
  const queue = await listReviewQueue(db, SYSTEM_ACTOR, siteId);
  if (!queue.ok) throw new Error(queue.issues.map((i) => i.message).join('; '));
  const waiting = await waitingIds(db, siteId);

  const plan = planRound(pace.value, queue.value.length, waiting.length);
  if ('result' in plan) return { result: plan.result, failure: null };

  let dispatched = 0;
  let failure: string | null = null;
  for (const briefId of waiting.slice(0, plan.dispatch)) {
    const result = await db.transaction((tx) =>
      dispatchBrief(tx, SYSTEM_ACTOR, siteId, briefId, options),
    );
    if (!result.ok) {
      failure = result.issues.map((i) => i.message).join('; ');
      break;
    }
    dispatched++;
    onDispatched();
  }
  return { result: closeRound(plan.dispatch, dispatched, failure), failure };
}

/** Ids das pautas que aguardam, na ordem da fila. */
async function waitingIds(db: Executor, siteId: string): Promise<number[]> {
  const rows = await db
    .select({ id: briefs.id })
    .from(briefs)
    .where(and(eq(briefs.siteId, siteId), isNull(briefs.productionId), isNull(briefs.discardedAt)))
    .orderBy(asc(briefs.position), asc(briefs.id));
  return rows.map((row) => row.id);
}

/** Reivindica a rodada do dia no site; `false` se outra já passou (ou está passando) por ele. */
async function claim(db: Executor, siteId: string, day: string): Promise<boolean> {
  const rows = await db
    .insert(generationRounds)
    .values({ siteId, day, result: 'em_andamento' })
    .onConflictDoNothing()
    .returning({ siteId: generationRounds.siteId });
  return rows.length > 0;
}

async function close(
  db: Executor,
  siteId: string,
  day: string,
  outcome: { result: RoundResult; dispatchedCount: number; failure: string | null },
): Promise<void> {
  await db
    .update(generationRounds)
    .set({ ...outcome, finishedAt: new Date() })
    .where(and(eq(generationRounds.siteId, siteId), eq(generationRounds.day, day)));
}
