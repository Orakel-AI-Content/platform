import type { Issue, Result } from '@orakel/content-model';
import { RESOURCES, TaxonomySchema, type Resources, type Taxonomy } from '@orakel/content-model/v1';
import { and, asc, eq, ne } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { taxonomies } from '../../db/schema/index.ts';
import { allocateId } from '../../db/site-ids.ts';
import { requireRole, type Action, type Actor } from '../access/rbac.ts';
import { recordPendingChange } from '../pending-changes/record.ts';
import { lockVersionInReview } from '../reviews/version-guard.ts';
import { amendInReview } from './contents.ts';
import { slugFrom } from './slug.ts';
import { checkWrite, parseInput, refuse, type WriteOptions } from './write.ts';

type TaxonomyInput = Omit<Taxonomy, 'id'>;

const TaxonomyInputSchema = TaxonomySchema.omit({ id: true });

/** Slug livre entre as taxonomias do mesmo tipo no site (ignorando a própria, na edição). */
async function checkSlug(
  tx: Executor,
  siteId: string,
  input: TaxonomyInput,
  except?: number,
): Promise<Result<void>> {
  const taken = await tx
    .select({ id: taxonomies.id })
    .from(taxonomies)
    .where(
      and(
        eq(taxonomies.siteId, siteId),
        eq(taxonomies.kind, input.kind),
        eq(taxonomies.slug, input.slug),
        except === undefined ? undefined : ne(taxonomies.id, except),
      ),
    );
  return taken.length > 0
    ? refuse(
        'taxonomy.slug_exists',
        `Já existe uma taxonomia do tipo ${input.kind} com o slug ${input.slug} neste site`,
        ['slug'],
      )
    : { ok: true, value: undefined };
}

/**
 * Cria uma taxonomia e registra a mudança pendente do site. `action` é a permissão exigida:
 * `content.write` na tela de taxonomias; `content.amend` quando o revisor aceita uma sugestão
 * (`acceptTaxonomySuggestion`), sem ganhar a tela.
 */
export async function createTaxonomy(
  tx: Executor,
  actor: Actor,
  siteId: string,
  input: TaxonomyInput,
  options: WriteOptions & { action?: Action } = {},
): Promise<Result<{ id: number }>> {
  const allowed = checkWrite(actor, options.action);
  if (!allowed.ok) return allowed;
  const parsed = parseInput(TaxonomyInputSchema, input);
  if (!parsed.ok) return parsed;
  const slug = await checkSlug(tx, siteId, parsed.value);
  if (!slug.ok) return slug;

  const id = await allocateId(tx, siteId, 'taxonomy', options.id);
  await tx.insert(taxonomies).values({ siteId, id, ...parsed.value });
  await recordPendingChange(tx, siteId, 'taxonomy', String(id));
  return { ok: true, value: { id } };
}

/** Edita uma taxonomia; a descrição ausente é apagada. */
export async function updateTaxonomy(
  tx: Executor,
  actor: Actor,
  siteId: string,
  id: number,
  input: TaxonomyInput,
): Promise<Result<void>> {
  const allowed = checkWrite(actor);
  if (!allowed.ok) return allowed;
  const parsed = parseInput(TaxonomyInputSchema, input);
  if (!parsed.ok) return parsed;
  const slug = await checkSlug(tx, siteId, parsed.value, id);
  if (!slug.ok) return slug;

  const { kind, slug: newSlug, name, description } = parsed.value;
  const updated = await tx
    .update(taxonomies)
    .set({ kind, slug: newSlug, name, description: description ?? null })
    .where(and(eq(taxonomies.siteId, siteId), eq(taxonomies.id, id)))
    .returning({ id: taxonomies.id });
  if (updated.length === 0) {
    return refuse('taxonomy.not_found', `Taxonomia ${id} não encontrada no site ${siteId}`);
  }
  await recordPendingChange(tx, siteId, 'taxonomy', String(id));
  return { ok: true, value: undefined };
}

/** Taxonomias do site, em ordem de ID; `kind` filtra por tipo. */
export async function listTaxonomies(
  db: Executor,
  actor: Actor,
  siteId: string,
  kind?: Taxonomy['kind'],
): Promise<Result<Taxonomy[]>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  const rows = await db
    .select()
    .from(taxonomies)
    .where(
      and(
        eq(taxonomies.siteId, siteId),
        kind === undefined ? undefined : eq(taxonomies.kind, kind),
      ),
    )
    .orderBy(asc(taxonomies.id));
  return {
    ok: true,
    value: rows.map(({ id, kind: rowKind, slug, name, description }) => ({
      id,
      kind: rowKind,
      slug,
      name,
      ...(description === null ? {} : { description }),
    })),
  };
}

/** Categoria ou tag que a produção do artigo sugeriu, só pelo nome (workspace#171). */
export type TaxonomySuggestion = { kind: 'category' | 'tag'; name: string };

/** Nome comparado sem diferenciar maiúsculas nem espaços nas pontas. */
export const sameTaxonomyName = (a: string, b: string): boolean =>
  a.trim().toLocaleLowerCase('pt-BR') === b.trim().toLocaleLowerCase('pt-BR');

class SuggestionAborted extends Error {
  readonly issues: Issue[];

  constructor(issues: Issue[]) {
    super('Sugestão de taxonomia recusada');
    this.issues = issues;
  }
}

/**
 * Aceita na revisão uma categoria ou tag sugerida (workspace#171, #1178): a taxonomia do mesmo
 * tipo e nome, se o site já tem, ou uma nova, com slug derivado do nome e a mudança pendente do
 * site; e então a correção em revisão (`amendInReview`, ADR 0022 da unidade) grava a N+1 com ela
 * em `taxonomyIds`. Exige `content.amend` e a versão vista ainda em revisão. Tudo num savepoint:
 * qualquer recusa desfaz a taxonomia criada e volta como `Result`.
 */
export async function acceptTaxonomySuggestion(
  tx: Executor,
  actor: Actor,
  siteId: string,
  contentId: number,
  version: number,
  suggestion: TaxonomySuggestion,
  resources: Resources = RESOURCES,
): Promise<Result<{ taxonomyId: number; created: boolean; version: number }>> {
  const allowed = checkWrite(actor, 'content.amend');
  if (!allowed.ok) return allowed;
  const name = suggestion.name.trim();
  try {
    return await tx.transaction(async (savepoint) => {
      const locked = await lockVersionInReview(savepoint, siteId, contentId, version, 'corrigida');
      if (!locked.ok) throw new SuggestionAborted(locked.issues);
      const data = locked.value.data;

      const sameKind = await savepoint
        .select({ id: taxonomies.id, name: taxonomies.name })
        .from(taxonomies)
        .where(and(eq(taxonomies.siteId, siteId), eq(taxonomies.kind, suggestion.kind)))
        .orderBy(asc(taxonomies.id));
      const existing = sameKind.find((row) => sameTaxonomyName(row.name, name));
      let taxonomyId = existing?.id;
      if (taxonomyId === undefined) {
        const slug = slugFrom(name);
        if (slug === '') {
          throw new SuggestionAborted([
            {
              code: 'taxonomy.slug_empty',
              message: `“${name}” não tem letras nem números para formar o slug; crie a taxonomia na tela de taxonomias`,
              path: [],
            },
          ]);
        }
        const created = await createTaxonomy(
          savepoint,
          actor,
          siteId,
          { kind: suggestion.kind, slug, name },
          { action: 'content.amend' },
        );
        if (!created.ok) throw new SuggestionAborted(created.issues);
        taxonomyId = created.value.id;
      }
      if (data.taxonomyIds.includes(taxonomyId)) {
        throw new SuggestionAborted([
          {
            code: 'taxonomy.already_applied',
            message: `“${name}” já está aplicada a este conteúdo`,
            path: [],
          },
        ]);
      }

      const amended = await amendInReview(
        savepoint,
        actor,
        siteId,
        contentId,
        version,
        { ...data, taxonomyIds: [...data.taxonomyIds, taxonomyId] },
        resources,
      );
      if (!amended.ok) throw new SuggestionAborted(amended.issues);
      return {
        ok: true as const,
        value: { taxonomyId, created: existing === undefined, version: amended.value.version },
      };
    });
  } catch (error) {
    if (error instanceof SuggestionAborted) return { ok: false, issues: error.issues };
    throw error;
  }
}
