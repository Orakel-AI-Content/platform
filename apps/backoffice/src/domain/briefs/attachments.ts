import type { Issue, Result } from '@orakel/content-model';
import { ATTACHMENT_MAX_LENGTH, ATTACHMENTS_MAX_COUNT } from '@orakel/generator-contract';
import { and, asc, count, eq } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { BRIEF_ATTACHMENT_KINDS, briefAttachments, briefs } from '../../db/schema/index.ts';
import { requireRole, type Actor } from '../access/rbac.ts';
import {
  ATTACHMENT_FILE_EXTENSIONS,
  ATTACHMENT_FILE_NAME_MAX_LENGTH,
  hasAttachmentFileExtension,
} from './attachment-files.ts';
import { lockSite, waitingBrief } from './briefs.ts';

// Anexos da pauta (workspace#169, R2): anotação, link ou texto de referência, sempre texto,
// que depois pautam a pesquisa do artigo. Os tetos são os do contrato com o motor, para o
// pedido de produção nunca estourar. Listar exige `site.read` e vale para a pauta em qualquer
// situação; acrescentar e remover exigem `content.write` e a pauta aguardando. Não vão para o
// site: gravar não registra mudança pendente. O texto de referência lido de um arquivo `.txt` ou
// `.md` guarda o nome do arquivo (`attachment-files.ts`); o arquivo em si não é guardado.

export type BriefAttachmentKind = (typeof BRIEF_ATTACHMENT_KINDS)[number];

export type BriefAttachment = {
  id: number;
  kind: BriefAttachmentKind;
  value: string;
  /** Nome do arquivo de onde veio o texto de referência, quando enviado como arquivo. */
  fileName: string | null;
  createdBy: string;
  createdAt: Date;
};

export type BriefAttachmentInput = { kind: unknown; value: unknown; fileName?: unknown };

const COLUMNS = {
  id: briefAttachments.id,
  kind: briefAttachments.kind,
  value: briefAttachments.value,
  fileName: briefAttachments.fileName,
  createdBy: briefAttachments.createdBy,
  createdAt: briefAttachments.createdAt,
};

/** Anexos da pauta do site, na ordem em que foram acrescentados. */
export async function listBriefAttachments(
  db: Executor,
  actor: Actor,
  siteId: string,
  briefId: number,
): Promise<Result<BriefAttachment[]>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  const [brief] = await db
    .select({ id: briefs.id })
    .from(briefs)
    .where(and(eq(briefs.siteId, siteId), eq(briefs.id, briefId)));
  if (brief === undefined) return briefNotFound(briefId);
  const rows = await db
    .select(COLUMNS)
    .from(briefAttachments)
    .where(eq(briefAttachments.briefId, briefId))
    .orderBy(asc(briefAttachments.id));
  return { ok: true, value: rows };
}

/** Acrescenta um anexo à pauta que aguarda, dentro do teto de anexos do contrato. */
export async function addBriefAttachment(
  tx: Executor,
  actor: Actor,
  siteId: string,
  briefId: number,
  input: BriefAttachmentInput,
): Promise<Result<BriefAttachment>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;
  const parsed = parseInput(input);
  if (!parsed.ok) return parsed;

  // A trava do site serializa os acréscimos: a contagem abaixo não muda até o fim da transação.
  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const brief = await waitingBrief(tx, siteId, briefId);
  if (!brief.ok) return brief;

  const [current] = await tx
    .select({ total: count() })
    .from(briefAttachments)
    .where(eq(briefAttachments.briefId, briefId));
  if ((current?.total ?? 0) >= ATTACHMENTS_MAX_COUNT) {
    return {
      ok: false,
      issues: [
        {
          code: 'brief.attachments_limit',
          message: `A pauta já tem o máximo de ${ATTACHMENTS_MAX_COUNT} anexos`,
          path: [],
        },
      ],
    };
  }

  const [row] = await tx
    .insert(briefAttachments)
    .values({ briefId, ...parsed.value, createdBy: actor.email })
    .returning(COLUMNS);
  if (row === undefined) throw new Error('Falha ao acrescentar o anexo');
  return { ok: true, value: row };
}

/** Remove um anexo da pauta que aguarda. */
export async function removeBriefAttachment(
  tx: Executor,
  actor: Actor,
  siteId: string,
  briefId: number,
  attachmentId: number,
): Promise<Result<void>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;

  const site = await lockSite(tx, siteId);
  if (!site.ok) return site;
  const brief = await waitingBrief(tx, siteId, briefId);
  if (!brief.ok) return brief;

  const removed = await tx
    .delete(briefAttachments)
    .where(and(eq(briefAttachments.briefId, briefId), eq(briefAttachments.id, attachmentId)))
    .returning({ id: briefAttachments.id });
  if (removed.length === 0) {
    return {
      ok: false,
      issues: [
        {
          code: 'brief.attachment_not_found',
          message: `Anexo ${attachmentId} não encontrado`,
          path: [],
        },
      ],
    };
  }
  return { ok: true, value: undefined };
}

function parseInput(
  input: BriefAttachmentInput,
): Result<{ kind: BriefAttachmentKind; value: string; fileName: string | null }> {
  const issues: Issue[] = [];
  const kind = BRIEF_ATTACHMENT_KINDS.find((candidate) => candidate === input.kind);
  if (kind === undefined) {
    issues.push({
      code: 'brief.attachment_kind_invalid',
      message: 'Escolha anotação, link ou texto de referência',
      path: ['kind'],
    });
  }
  const value = typeof input.value === 'string' ? input.value.trim() : '';
  if (value === '') {
    issues.push({
      code: 'brief.attachment_required',
      message: 'Informe o conteúdo do anexo',
      path: ['value'],
    });
  } else if (value.length > ATTACHMENT_MAX_LENGTH) {
    issues.push({
      code: 'brief.attachment_too_long',
      message: `O anexo passa de ${ATTACHMENT_MAX_LENGTH} caracteres`,
      path: ['value'],
    });
  } else if (kind === 'link' && !isHttpUrl(value)) {
    issues.push({
      code: 'brief.attachment_link_invalid',
      message: 'Informe um link que comece com http:// ou https://',
      path: ['value'],
    });
  }
  const fileName = parseFileName(input.fileName, kind, issues);
  if (issues.length > 0 || kind === undefined) return { ok: false, issues };
  return { ok: true, value: { kind, value, fileName } };
}

/** Nome do arquivo, só para texto de referência e só `.txt`/`.md`; ausente vira `null`. */
function parseFileName(
  input: unknown,
  kind: BriefAttachmentKind | undefined,
  issues: Issue[],
): string | null {
  if (input === undefined || input === null) return null;
  const name = typeof input === 'string' ? input.trim() : '';
  const reject = (code: string, message: string) => {
    issues.push({ code, message, path: ['fileName'] });
    return null;
  };
  if (kind !== undefined && kind !== 'reference') {
    return reject(
      'brief.attachment_file_kind_invalid',
      'Só o texto de referência vem de um arquivo',
    );
  }
  if (name.length > ATTACHMENT_FILE_NAME_MAX_LENGTH) {
    return reject(
      'brief.attachment_file_name_too_long',
      `O nome do arquivo passa de ${ATTACHMENT_FILE_NAME_MAX_LENGTH} caracteres`,
    );
  }
  if (!hasAttachmentFileExtension(name)) {
    return reject(
      'brief.attachment_file_type_invalid',
      `Envie um arquivo ${ATTACHMENT_FILE_EXTENSIONS.join(' ou ')}`,
    );
  }
  return name;
}

function isHttpUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === 'http:' || protocol === 'https:';
}

function briefNotFound(briefId: number): Result<never> {
  return {
    ok: false,
    issues: [{ code: 'brief.not_found', message: `Pauta ${briefId} não encontrada`, path: [] }],
  };
}
