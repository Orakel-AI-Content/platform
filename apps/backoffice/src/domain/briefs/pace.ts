import type { Issue, Result } from '@orakel/content-model';
import { eq } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { generationPaces } from '../../db/schema/index.ts';
import { requireRole, type Actor } from '../access/rbac.ts';
import { lockSite } from './briefs.ts';

// Ritmo da geração diária do site (workspace#170, R1 e R3): quantos artigos a rodada dispara
// por dia, o teto da fila de revisão e se a geração está pausada. Uma linha por site, sem
// versão; site sem linha vale `DEFAULT_PACE`. Não vai para o site: gravar não registra
// mudança pendente. A pausa é só da geração: não mexe em `sites.state`. Ver exige
// `site.read`; gravar, `content.write`.

export type Pace = {
  /** Artigos disparados por rodada diária. */
  dailyCount: number;
  /** Teto da fila de revisão: no teto ou acima, a rodada não dispara. */
  reviewQueueLimit: number;
  paused: boolean;
};

export type SavedPace = Pace & {
  /** E-mail de quem salvou por último; `null` enquanto o site usa os padrões. */
  updatedBy: string | null;
  updatedAt: Date | null;
};

export type PaceInput = { dailyCount: unknown; reviewQueueLimit: unknown };

/** Ritmo de quem nunca gravou: ativa, 1 artigo por dia, teto 5 (iguais aos `default` da tabela). */
export const DEFAULT_PACE: Readonly<Pace> = { dailyCount: 1, reviewQueueLimit: 5, paused: false };

const COLUMNS = {
  dailyCount: generationPaces.dailyCount,
  reviewQueueLimit: generationPaces.reviewQueueLimit,
  paused: generationPaces.paused,
  updatedBy: generationPaces.updatedBy,
  updatedAt: generationPaces.updatedAt,
};

/** Ritmo efetivo do site: o gravado, ou os padrões se nunca foi gravado. */
export async function getPace(
  db: Executor,
  actor: Actor,
  siteId: string,
): Promise<Result<SavedPace>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  const [row] = await db
    .select(COLUMNS)
    .from(generationPaces)
    .where(eq(generationPaces.siteId, siteId));
  return { ok: true, value: row ?? { ...DEFAULT_PACE, updatedBy: null, updatedAt: null } };
}

/** Grava quantidade diária e teto, mantendo a pausa como está. */
export async function savePace(
  tx: Executor,
  actor: Actor,
  siteId: string,
  input: PaceInput,
): Promise<Result<{ updatedAt: Date }>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;
  const parsed = parseInput(input);
  if (!parsed.ok) return parsed;
  return upsert(tx, actor, siteId, parsed.value);
}

/** Pausa (`true`) ou retoma (`false`) a geração diária, mantendo quantidade e teto. */
export async function setPaused(
  tx: Executor,
  actor: Actor,
  siteId: string,
  paused: boolean,
): Promise<Result<{ updatedAt: Date }>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;
  return upsert(tx, actor, siteId, { paused });
}

/** Site sem linha ganha uma com os `default` da tabela nos campos que não mudam. */
async function upsert(
  tx: Executor,
  actor: Actor,
  siteId: string,
  fields: Partial<Pace>,
): Promise<Result<{ updatedAt: Date }>> {
  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const updatedAt = new Date();
  const set = { ...fields, updatedBy: actor.email, updatedAt };
  await tx
    .insert(generationPaces)
    .values({ siteId, ...set })
    .onConflictDoUpdate({ target: generationPaces.siteId, set });
  return { ok: true, value: { updatedAt } };
}

function parseInput(input: PaceInput): Result<Pick<Pace, 'dailyCount' | 'reviewQueueLimit'>> {
  const issues: Issue[] = [];
  if (!isCount(input.dailyCount)) {
    issues.push({
      code: 'pace.daily_count_invalid',
      message: 'Informe um número inteiro, zero ou mais',
      path: ['dailyCount'],
    });
  }
  if (!isCount(input.reviewQueueLimit)) {
    issues.push({
      code: 'pace.review_queue_limit_invalid',
      message: 'Informe um número inteiro, zero ou mais',
      path: ['reviewQueueLimit'],
    });
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    value: {
      dailyCount: input.dailyCount as number,
      reviewQueueLimit: input.reviewQueueLimit as number,
    },
  };
}

/** Inteiro de 0 até o limite do `integer` do Postgres. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2 ** 31 - 1;
}
