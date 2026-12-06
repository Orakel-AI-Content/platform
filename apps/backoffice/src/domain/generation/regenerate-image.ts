import type { Issue, Result } from '@orakel/content-model';
import {
  RegenerateImageRequestSchema,
  type ProfileSectionId,
  type RegenerateImageRequest,
  type RegenerateImageResponse,
} from '@orakel/generator-contract';
import { and, desc, eq } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { contents, contentVersions } from '../../db/schema/index.ts';
import { can, requireRole, type Actor } from '../access/rbac.ts';
import type { GeneratorResult } from '../generator/client.ts';
import { siteGenerationInputs } from './site-generation-inputs.ts';

// Outra imagem por comentário (workspace#173, R5; platform#1204): no editor de conteúdo, quem
// edita pede outra imagem para a capa ou um bloco de imagem. Aqui ficam a permissão (a mesma de
// editar o conteúdo: `content.write`, ou `content.amend` com a versão mais recente em revisão,
// como na correção do revisor, ADR 0022), a conferência de que o conteúdo é do site e o pedido ao motor, com o
// perfil do site e o conteúdo como origem (o custo fica ligado a ele). Nada é gravado: o motor
// devolve a chave do envio, que o editor acompanha até a mídia ficar pronta, e a troca só vale
// quando a pessoa salva. Título e texto alternativo vêm do editor, como a pessoa os vê.

/** Pede ao motor outra imagem; `regenerateImage` com as credenciais do Backoffice. */
export type ImageRegenerator = (
  request: RegenerateImageRequest,
) => Promise<GeneratorResult<RegenerateImageResponse>>;

/** O pedido do editor: título e texto alternativo atuais e o comentário de quem pede. */
export type OtherImageInput = { title: unknown; currentAlt: unknown; comment: unknown };

/** Seções do perfil exigidas pela receita e ausentes, quando o motor recusa por isso. */
export type MissingSectionsIssue = Issue & { missingSections: ProfileSectionId[] };

const issue = (code: string, message: string): Result<never> => ({
  ok: false,
  issues: [{ code, message, path: [] }],
});

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * Pede ao motor outra imagem para um campo do conteúdo `contentId` do site. `regenerate` nulo é
 * o motor não configurado. Exige `content.write`, ou `content.amend` com a versão mais recente
 * `em_revisao` (o revisor no passo Ajustes). Recusas, por código: `forbidden`,
 * `content.not_found`, `review.not_in_review`,
 * `image.invalid_request` (comentário vazio, texto longo demais),
 * `image.generator_not_configured`, `image.generator_missing_sections` (com
 * `missingSections`) e `image.generator_<motivo>` para as demais falhas do motor.
 */
export async function requestOtherImage(
  db: Executor,
  actor: Actor,
  siteId: string,
  contentId: number,
  input: OtherImageInput,
  regenerate: ImageRegenerator | null,
): Promise<Result<RegenerateImageResponse>> {
  const writer = can(actor, 'content.write');
  if (!writer && !can(actor, 'content.amend')) {
    const refused = requireRole(actor, 'content.write');
    if (!refused.ok) return refused;
  }

  const [content] = await db
    .select({ id: contents.id })
    .from(contents)
    .where(and(eq(contents.siteId, siteId), eq(contents.id, contentId)));
  if (content === undefined) {
    return issue('content.not_found', `Conteúdo ${contentId} não encontrado`);
  }
  if (!writer) {
    const [latest] = await db
      .select({ status: contentVersions.status })
      .from(contentVersions)
      .where(and(eq(contentVersions.siteId, siteId), eq(contentVersions.contentId, contentId)))
      .orderBy(desc(contentVersions.version))
      .limit(1);
    if (latest?.status !== 'em_revisao') {
      return issue(
        'review.not_in_review',
        `O conteúdo ${contentId} não está em revisão: só a correção da revisão pede outra imagem`,
      );
    }
  }

  const { profile } = await siteGenerationInputs(db, siteId);
  const parsed = RegenerateImageRequestSchema.safeParse({
    source: { siteId, contentId },
    profile,
    title: text(input.title),
    currentAlt: text(input.currentAlt),
    comment: text(input.comment),
  });
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((problem) => `${problem.path.join('.')}: ${problem.message}`)
      .join('; ');
    return issue('image.invalid_request', detail);
  }
  if (regenerate === null) {
    return issue(
      'image.generator_not_configured',
      'O motor de geração não está configurado no Backoffice',
    );
  }

  const result = await regenerate(parsed.data);
  if (result.ok) return result;
  const { error } = result;
  if (error.kind === 'missing_sections') {
    const missing: MissingSectionsIssue = {
      code: 'image.generator_missing_sections',
      message: error.message,
      path: [],
      missingSections: error.missingSections,
    };
    return { ok: false, issues: [missing] };
  }
  return issue(`image.generator_${error.kind}`, error.message);
}
