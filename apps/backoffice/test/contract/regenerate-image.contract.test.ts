import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { and, eq } from 'drizzle-orm';

import { readFixture } from '../../src/bin/seed.ts';
import type { Db } from '../../src/db/client.ts';
import { contentVersions } from '../../src/db/schema/index.ts';
import { GENERATOR_ACTOR, SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import type { ContentEdit } from '../../src/domain/content/contents.ts';
import { createForReview } from '../../src/domain/content/generated.ts';
import {
  requestOtherImage,
  type ImageRegenerator,
  type MissingSectionsIssue,
} from '../../src/domain/generation/regenerate-image.ts';
import {
  saveSiteProfile,
  SITE_PROFILE_FIELDS,
  type SiteProfileInput,
} from '../../src/domain/generation/site-profile.ts';
import { importSnapshot } from '../../src/domain/import/import-snapshot.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

// Outra imagem por comentário (platform#1204) no Postgres: a permissão é a de editar o
// conteúdo (`content.write`, ou `content.amend` com a versão mais recente em revisão), o conteúdo precisa ser do site, e o pedido ao motor leva o perfil salvo e o
// conteúdo como origem. O motor é um dublê (`ImageRegenerator`).

let db: Db;
let close: () => Promise<void>;

const SITE = 'exemplo-a';
const editor: Actor = { email: 'editora@orakel.local', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@orakel.local', roles: ['revisor'] };
const operacao: Actor = { email: 'operacao@orakel.local', roles: ['operacao'] };
const input = { title: 'Café coado', currentAlt: 'Xícara de café', comment: 'Mostre o filtro' };
const response = { uploadKey: `media-originals/uploads/${SITE}/nova.png`, alt: 'Filtro de papel' };

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  const imported = await importSnapshot(db, SYSTEM_ACTOR, await readFixture(SITE));
  if (!imported.ok) throw new Error(JSON.stringify(imported.issues));
});

/** Artigo do gerador em revisão (versão 1), a partir do conteúdo 1 do fixture; devolve o id. */
async function inReview(): Promise<number> {
  const [base] = await db
    .select({ data: contentVersions.data })
    .from(contentVersions)
    .where(and(eq(contentVersions.siteId, SITE), eq(contentVersions.contentId, 1)));
  if (base === undefined) throw new Error('conteúdo 1 sem versão');
  const article: ContentEdit = { ...base.data, title: 'Café coado', slug: 'cafe-coado' };
  const created = await createForReview(db, GENERATOR_ACTOR, SITE, article);
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  return created.value.id;
}

const accepting = () =>
  vi.fn<ImageRegenerator>(() => Promise.resolve({ ok: true, value: response }));

describe('requestOtherImage', () => {
  it('pede a imagem ao motor com o perfil do site e o conteúdo como origem', async () => {
    const profile = Object.fromEntries(
      SITE_PROFILE_FIELDS.map((field) => [field, '']),
    ) as SiteProfileInput;
    profile.visualStyle = 'Fotos claras, luz natural';
    const saved = await saveSiteProfile(db, editor, SITE, profile);
    expect(saved.ok).toBe(true);
    const regenerate = accepting();

    const result = await requestOtherImage(db, editor, SITE, 1, input, regenerate);

    expect(result).toEqual({ ok: true, value: response });
    expect(regenerate).toHaveBeenCalledWith({
      source: { siteId: SITE, contentId: 1 },
      profile: { visual_style: 'Fotos claras, luz natural' },
      ...input,
    });
  });

  it('recusa quem não edita conteúdo, sem chamar o motor', async () => {
    const regenerate = accepting();
    const result = await requestOtherImage(db, operacao, SITE, 1, input, regenerate);
    expect(result.ok ? undefined : result.issues[0]?.code).toBe('forbidden');
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('aceita o revisor (content.amend) com a versão mais recente em revisão', async () => {
    const contentId = await inReview();
    const regenerate = accepting();

    const result = await requestOtherImage(db, revisor, SITE, contentId, input, regenerate);

    expect(result).toEqual({ ok: true, value: response });
    expect(regenerate).toHaveBeenCalledOnce();
  });

  it('recusa o revisor com o conteúdo fora da revisão, sem chamar o motor', async () => {
    const regenerate = accepting();
    const result = await requestOtherImage(db, revisor, SITE, 1, input, regenerate);
    expect(result.ok ? undefined : result.issues[0]?.code).toBe('review.not_in_review');
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('recusa conteúdo de outro site ou inexistente', async () => {
    const regenerate = accepting();
    const other = await requestOtherImage(db, editor, 'exemplo-b', 1, input, regenerate);
    const missing = await requestOtherImage(db, editor, SITE, 9999, input, regenerate);
    expect(other.ok ? undefined : other.issues[0]?.code).toBe('content.not_found');
    expect(missing.ok ? undefined : missing.issues[0]?.code).toBe('content.not_found');
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('recusa o comentário vazio', async () => {
    const regenerate = accepting();
    const result = await requestOtherImage(
      db,
      editor,
      SITE,
      1,
      { ...input, comment: '   ' },
      regenerate,
    );
    expect(result.ok ? undefined : result.issues[0]?.code).toBe('image.invalid_request');
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('avisa o motor não configurado', async () => {
    const result = await requestOtherImage(db, editor, SITE, 1, input, null);
    expect(result.ok ? undefined : result.issues[0]?.code).toBe('image.generator_not_configured');
  });

  it('devolve a falha do motor pelo motivo, e as seções ausentes', async () => {
    const down = vi.fn<ImageRegenerator>(() =>
      Promise.resolve({ ok: false, error: { kind: 'unreachable', message: 'fora do ar' } }),
    );
    const incomplete = vi.fn<ImageRegenerator>(() =>
      Promise.resolve({
        ok: false,
        error: { kind: 'missing_sections', message: 'faltam', missingSections: ['visual_style'] },
      }),
    );

    const unreachable = await requestOtherImage(db, editor, SITE, 1, input, down);
    const missing = await requestOtherImage(db, editor, SITE, 1, input, incomplete);

    expect(unreachable.ok ? undefined : unreachable.issues[0]?.code).toBe(
      'image.generator_unreachable',
    );
    const [problem] = missing.ok ? [] : (missing.issues as MissingSectionsIssue[]);
    expect(problem?.code).toBe('image.generator_missing_sections');
    expect(problem?.missingSections).toEqual(['visual_style']);
  });
});
