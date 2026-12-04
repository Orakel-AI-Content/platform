import type { Issue, Result } from '@orakel/content-model';
import { PROFILE_SECTION_MAX_LENGTH, type Profile } from '@orakel/generator-contract';
import { eq } from 'drizzle-orm';

import type { Executor } from '../../db/client.ts';
import { siteProfiles, sites } from '../../db/schema/index.ts';
import { requireRole, type Actor } from '../access/rbac.ts';

// Perfil do site para a geração (workspace#165, R1): uma linha por site, sem versão, que
// substitui o contexto editorial (`editorial-contexts.ts`, até a workspace#188). Não vai
// para o site: gravar não registra mudança pendente. Escrever exige `content.write`, como os
// textos institucionais. O motor recebe o `Profile` do contrato, lido do banco a cada pedido.

/** Campos que a pessoa edita; texto vazio é seção não preenchida. */
export const SITE_PROFILE_FIELDS = [
  'description',
  'themeAudience',
  'editorialStyle',
  'seo',
  'monetization',
  'visualStyle',
  'factResponsible',
  'factContact',
  'factServices',
] as const;
export type SiteProfileField = (typeof SITE_PROFILE_FIELDS)[number];

export type SiteProfileInput = Record<SiteProfileField, string>;

export type SiteProfile = SiteProfileInput & {
  /** E-mail de quem salvou por último. */
  updatedBy: string;
  updatedAt: Date;
};

/** Seções do contrato que vêm de uma coluna só; a ficha de fatos é montada à parte. */
const SECTION_COLUMNS = {
  theme_audience: 'themeAudience',
  editorial_style: 'editorialStyle',
  seo: 'seo',
  monetization: 'monetization',
  visual_style: 'visualStyle',
} as const satisfies Partial<Record<keyof Profile, SiteProfileField>>;

/** Rótulos da ficha de fatos no texto que vai ao motor, na ordem em que aparecem. */
const FACT_LABELS = [
  ['factResponsible', 'Responsável'],
  ['factContact', 'Contato'],
  ['factServices', 'Serviços usados'],
] as const satisfies readonly (readonly [SiteProfileField, string])[];

const COLUMNS = {
  description: siteProfiles.description,
  themeAudience: siteProfiles.themeAudience,
  editorialStyle: siteProfiles.editorialStyle,
  seo: siteProfiles.seo,
  monetization: siteProfiles.monetization,
  visualStyle: siteProfiles.visualStyle,
  factResponsible: siteProfiles.factResponsible,
  factContact: siteProfiles.factContact,
  factServices: siteProfiles.factServices,
  updatedBy: siteProfiles.updatedBy,
  updatedAt: siteProfiles.updatedAt,
};

/** Perfil salvo do site, ou `undefined` se nunca foi salvo. */
export async function getSiteProfile(
  db: Executor,
  actor: Actor,
  siteId: string,
): Promise<Result<SiteProfile | undefined>> {
  const allowed = requireRole(actor, 'site.read');
  if (!allowed.ok) return allowed;
  return { ok: true, value: await read(db, siteId) };
}

/**
 * Grava o perfil inteiro do site, substituindo o anterior: o último a salvar vence. Cada
 * campo chega aparado; o que passa do teto do contrato é recusado sem gravar nada.
 */
export async function saveSiteProfile(
  tx: Executor,
  actor: Actor,
  siteId: string,
  input: SiteProfileInput,
): Promise<Result<{ updatedAt: Date }>> {
  const allowed = requireRole(actor, 'content.write');
  if (!allowed.ok) return allowed;

  const fields = normalize(input);
  const issues = validate(fields);
  if (issues.length > 0) return { ok: false, issues };

  const [site] = await tx.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId));
  if (site === undefined) {
    return {
      ok: false,
      issues: [{ code: 'site.not_found', message: `Site ${siteId} não encontrado`, path: [] }],
    };
  }
  const updatedAt = new Date();
  await tx
    .insert(siteProfiles)
    .values({ siteId, ...fields, updatedBy: actor.email, updatedAt })
    .onConflictDoUpdate({
      target: siteProfiles.siteId,
      set: { ...fields, updatedBy: actor.email, updatedAt },
    });
  return { ok: true, value: { updatedAt } };
}

/**
 * Perfil do site no formato do motor, lido do banco agora: site sem perfil devolve `{}`.
 * Sem ator, como `currentEditorialContext`: a permissão fica em quem dispara a geração.
 */
export async function siteProfileForGenerator(db: Executor, siteId: string): Promise<Profile> {
  const row = await read(db, siteId);
  return row === undefined ? {} : toProfile(row);
}

/**
 * Monta o mapa seção → texto: seção vazia fica de fora, e a ficha de fatos só entra quando
 * responsável, contato e serviços usados têm conteúdo, juntados com rótulo, um por linha.
 * A descrição curta não vai ao motor.
 */
export function toProfile(fields: SiteProfileInput): Profile {
  const profile: Profile = {};
  for (const [section, column] of Object.entries(SECTION_COLUMNS) as [
    keyof typeof SECTION_COLUMNS,
    SiteProfileField,
  ][]) {
    const text = fields[column].trim();
    if (text !== '') profile[section] = text;
  }
  const facts = FACT_LABELS.map(([column, label]) => [label, fields[column].trim()] as const);
  if (facts.every(([, text]) => text !== '')) {
    profile.fact_sheet = facts.map(([label, text]) => `${label}: ${text}`).join('\n');
  }
  return profile;
}

function normalize(input: SiteProfileInput): SiteProfileInput {
  const entries = SITE_PROFILE_FIELDS.map((field) => {
    const value: unknown = input[field];
    return [field, typeof value === 'string' ? value.trim() : ''] as const;
  });
  return Object.fromEntries(entries) as SiteProfileInput;
}

function validate(fields: SiteProfileInput): Issue[] {
  const issues: Issue[] = SITE_PROFILE_FIELDS.filter(
    (field) => fields[field].length > PROFILE_SECTION_MAX_LENGTH,
  ).map((field) => ({
    code: 'site_profile.too_long',
    message: `Use até ${PROFILE_SECTION_MAX_LENGTH} caracteres`,
    path: [field],
  }));
  // Os três campos juntos, com rótulo, também precisam caber numa seção do contrato.
  const factSheet = toProfile(fields).fact_sheet;
  if (issues.length === 0 && factSheet !== undefined) {
    if (factSheet.length > PROFILE_SECTION_MAX_LENGTH) {
      issues.push({
        code: 'site_profile.fact_sheet_too_long',
        message: `A ficha de fatos inteira tem de caber em ${PROFILE_SECTION_MAX_LENGTH} caracteres`,
        path: ['factSheet'],
      });
    }
  }
  return issues;
}

async function read(db: Executor, siteId: string): Promise<SiteProfile | undefined> {
  const [row] = await db.select(COLUMNS).from(siteProfiles).where(eq(siteProfiles.siteId, siteId));
  return row;
}
