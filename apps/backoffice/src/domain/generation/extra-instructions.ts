import type { Issue, Result } from '@orakel/content-model';
import { EXTRA_INSTRUCTIONS_MAX_LENGTH } from '@orakel/generator-contract';
import { and, eq } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { siteExtraInstructions, sites } from '../../db/schema/index.ts';
import { requireRole, type Actor } from '../access/rbac.ts';

// Instruções extras do site por tipo de texto (workspace#166, R1): um texto por site e tipo,
// sem versão. Não vão para o site: gravar não registra mudança pendente. Escrever exige
// `content.write`, como o perfil do site. O Backoffice manda a instrução do tipo em cada
// pedido ao motor; a lista de tipos é daqui, não do contrato. Instrução vazia é o mesmo que
// não ter instrução: gravar vazio apaga a linha.

/** Os cinco tipos do R1: artigo, autor, categorias e tags, políticas e institucionais, SEO. */
export const EXTRA_INSTRUCTION_KINDS = [
  'article',
  'author',
  'taxonomy',
  'policies',
  'seo',
] as const;
export type ExtraInstructionKind = (typeof EXTRA_INSTRUCTION_KINDS)[number];

export type ExtraInstruction = {
  body: string;
  /** E-mail de quem salvou por último. */
  updatedBy: string;
  updatedAt: Date;
};

/** Só os tipos com instrução; tipo ausente é tipo sem instrução. */
export type ExtraInstructions = Partial<Record<ExtraInstructionKind, ExtraInstruction>>;

const COLUMNS = {
  textKind: siteExtraInstructions.textKind,
  body: siteExtraInstructions.body,
  updatedBy: siteExtraInstructions.updatedBy,
  updatedAt: siteExtraInstructions.updatedAt,
};

export function isExtraInstructionKind(value: unknown): value is ExtraInstructionKind {
  return (EXTRA_INSTRUCTION_KINDS as readonly unknown[]).includes(value);
}

/** Instruções extras do site, por tipo. */
export async function getExtraInstructions(
  db: Executor,
  actor: Actor,
  siteId: string,
): Promise<Result<ExtraInstructions>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  const rows = await db
    .select(COLUMNS)
    .from(siteExtraInstructions)
    .where(eq(siteExtraInstructions.siteId, siteId));
  const value: ExtraInstructions = {};
  for (const { textKind, ...row } of rows) {
    // Tipo que saiu da lista fica guardado, mas não é lido.
    if (isExtraInstructionKind(textKind)) value[textKind] = row;
  }
  return { ok: true, value };
}

/**
 * Grava a instrução de um tipo do site, substituindo a anterior: o último a salvar vence. O
 * texto chega aparado; vazio apaga a instrução. Tipo fora da lista e texto acima do teto do
 * contrato são recusados sem consultar o banco.
 */
export async function saveExtraInstruction(
  tx: Executor,
  actor: Actor,
  siteId: string,
  kind: ExtraInstructionKind,
  body: string,
): Promise<Result<{ updatedAt: Date }>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;

  if (!isExtraInstructionKind(kind)) {
    return {
      ok: false,
      issues: [
        {
          code: 'extra_instruction.unknown_kind',
          message: `Tipo de texto desconhecido: ${String(kind)}`,
          path: ['kind'],
        },
      ],
    };
  }
  const text = normalize(body);
  if (text.length > EXTRA_INSTRUCTIONS_MAX_LENGTH)
    return { ok: false, issues: [tooLong(['body'])] };
  return write(tx, actor, siteId, { [kind]: text });
}

/**
 * Grava as instruções dos cinco tipos de uma vez, como a tela as salva: tudo ou nada. Cada
 * texto chega aparado; tipo ausente ou vazio fica sem instrução. Os cinco são conferidos
 * antes de tocar no banco, e o texto acima do teto volta no caminho do próprio tipo.
 */
export async function saveExtraInstructions(
  tx: Executor,
  actor: Actor,
  siteId: string,
  input: Partial<Record<ExtraInstructionKind, unknown>>,
): Promise<Result<{ updatedAt: Date }>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;

  const texts = Object.fromEntries(
    EXTRA_INSTRUCTION_KINDS.map((kind) => [kind, normalize(input[kind])]),
  ) as Record<ExtraInstructionKind, string>;
  const issues = EXTRA_INSTRUCTION_KINDS.filter(
    (kind) => texts[kind].length > EXTRA_INSTRUCTIONS_MAX_LENGTH,
  ).map((kind) => tooLong([kind]));
  if (issues.length > 0) return { ok: false, issues };
  return write(tx, actor, siteId, texts);
}

function normalize(body: unknown): string {
  return typeof body === 'string' ? body.trim() : '';
}

function tooLong(path: string[]): Issue {
  return {
    code: 'extra_instruction.too_long',
    message: `Use até ${EXTRA_INSTRUCTIONS_MAX_LENGTH} caracteres`,
    path,
  };
}

/** Grava os textos já validados: vazio apaga a linha do tipo. */
async function write(
  tx: Executor,
  actor: Actor,
  siteId: string,
  texts: Partial<Record<ExtraInstructionKind, string>>,
): Promise<Result<{ updatedAt: Date }>> {
  const [site] = await tx.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId));
  if (site === undefined) {
    return {
      ok: false,
      issues: [{ code: 'site.not_found', message: `Site ${siteId} não encontrado`, path: [] }],
    };
  }
  const updatedAt = new Date();
  for (const [kind, text] of Object.entries(texts) as [ExtraInstructionKind, string][]) {
    if (text === '') {
      await tx.delete(siteExtraInstructions).where(byKey(siteId, kind));
      continue;
    }
    await tx
      .insert(siteExtraInstructions)
      .values({ siteId, textKind: kind, body: text, updatedBy: actor.email, updatedAt })
      .onConflictDoUpdate({
        target: [siteExtraInstructions.siteId, siteExtraInstructions.textKind],
        set: { body: text, updatedBy: actor.email, updatedAt },
      });
  }
  return { ok: true, value: { updatedAt } };
}

/**
 * Texto da instrução extra de um tipo do site, lido do banco agora, ou `undefined` sem
 * instrução. Sem ator, como `siteProfileForGenerator`: a permissão fica em quem dispara a
 * geração.
 */
export async function extraInstructionForGenerator(
  db: Executor,
  siteId: string,
  kind: ExtraInstructionKind,
): Promise<string | undefined> {
  const [row] = await db
    .select({ body: siteExtraInstructions.body })
    .from(siteExtraInstructions)
    .where(byKey(siteId, kind));
  return row?.body;
}

function byKey(siteId: string, kind: ExtraInstructionKind) {
  return and(eq(siteExtraInstructions.siteId, siteId), eq(siteExtraInstructions.textKind, kind));
}
