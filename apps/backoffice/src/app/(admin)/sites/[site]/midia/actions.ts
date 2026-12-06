'use server';

import { currentActor } from '@/auth/request-actor.ts';
import { PROFILE_SECTION_LABEL } from '@/components/generation/generationResult.ts';
import type { ImageRequestResult } from '@/components/media/imageRequestActions.ts';
import type { MediaItem } from '@/components/media/MediaLibrary';
import { getDb } from '@/db/client.ts';
import { getMediaByIds, listMediaPage } from '@/domain/content/media.ts';
import {
  requestOtherImage,
  type MissingSectionsIssue,
} from '@/domain/generation/regenerate-image.ts';
import { regenerateImage } from '@/domain/generator/client.ts';
import { getUploads, type UploadState } from '@/domain/media/upload.ts';
import { currentConfig } from '@/domain/sites/sites.ts';
import { getEnv } from '@/env.ts';

import { MEDIA_PAGE_SIZE, mediaItems } from './items.ts';

/** Uma página da grade de miniaturas (#180) ou da biblioteca (#186). */
export type MediaPage = { items: MediaItem[]; total: number; page: number; pageSize: number };

/**
 * Página `page` da biblioteca, com `MEDIA_PAGE_SIZE` mídias e o total, para a grade do editor
 * (#180) e para a releitura da tela Mídia depois de um envio, com a busca por nome (#186).
 * Papel no domínio (`site.read`); `null` sem sessão, permissão, site ou com página inválida.
 */
export async function listMediaPageAction(
  siteId: string,
  page: number,
  search = '',
): Promise<MediaPage | null> {
  const actor = await currentActor();
  if (!actor.ok) return null;
  const db = getDb().db;
  const result = await listMediaPage(db, actor.value, siteId, {
    page,
    pageSize: MEDIA_PAGE_SIZE,
    search,
  });
  if (!result.ok) return null;
  const config = await currentConfig(db, siteId);
  if (config === undefined) return null;
  return {
    items: mediaItems(config.domains[0] ?? '', result.value.items),
    total: result.value.total,
    page,
    pageSize: MEDIA_PAGE_SIZE,
  };
}

/**
 * Mídias do site pelos IDs, já com a miniatura (#180): o valor atual de um campo. IDs de outro
 * site ou inexistentes ficam de fora; `null` sem sessão, permissão, site ou com IDs inválidos.
 */
export async function mediaByIdsAction(siteId: string, ids: number[]): Promise<MediaItem[] | null> {
  const actor = await currentActor();
  if (!actor.ok) return null;
  const db = getDb().db;
  const result = await getMediaByIds(db, actor.value, siteId, ids);
  if (!result.ok) return null;
  const config = await currentConfig(db, siteId);
  if (config === undefined) return null;
  return mediaItems(config.domains[0] ?? '', result.value);
}

/**
 * Estado dos envios pelas chaves devolvidas pela rota (#188), para a fila de envio acompanhar
 * cada arquivo até pronto ou recusado. `null` sem sessão, permissão ou com chaves demais.
 */
export async function uploadStatusAction(
  siteId: string,
  keys: string[],
): Promise<UploadState[] | null> {
  const actor = await currentActor();
  if (!actor.ok) return null;
  const result = await getUploads(getDb().db, actor.value, siteId, keys);
  return result.ok ? result.value : null;
}

/** Aviso de cada recusa do pedido de outra imagem; a imagem atual fica no campo. */
const IMAGE_MESSAGES: Record<string, string> = {
  forbidden: 'Você não tem permissão para editar este conteúdo.',
  'content.not_found': 'O conteúdo não foi encontrado; recarregue a página.',
  'review.not_in_review': 'O conteúdo não está mais em revisão; recarregue a página.',
  'image.invalid_request': 'O pedido não é válido: confira o comentário e o título.',
  'image.generator_not_configured': 'O motor de geração não está configurado neste ambiente.',
  'image.generator_unreachable':
    'O motor de geração não respondeu. Confira se ele está no ar e tente de novo.',
};
const IMAGE_FAILED = 'O motor de geração não conseguiu criar a imagem. Tente de novo.';

/**
 * Pede ao motor outra imagem para um campo do conteúdo (platform#1204), com o comentário de
 * quem edita: devolve a chave do envio, que o campo acompanha pelo `uploadStatusAction`, e o
 * texto alternativo novo. Nada é gravado: a troca vale quando a pessoa salva. `siteId` e
 * `contentId` vêm ligados pela página; a permissão é do domínio (`requestOtherImage`).
 */
export async function regenerateImageAction(
  siteId: string,
  contentId: number,
  value: unknown,
): Promise<ImageRequestResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: 'Sessão inválida; entre de novo.' };
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  const { title, currentAlt, comment } = (value ?? {}) as Record<string, unknown>;
  const result = await requestOtherImage(
    getDb().db,
    actor.value,
    siteId,
    contentId,
    { title, currentAlt, comment },
    baseUrl === undefined || token === undefined
      ? null
      : (request) => regenerateImage({ baseUrl, token }, request),
  );
  if (result.ok) return { ok: true, ...result.value };
  const [problem] = result.issues;
  if (problem?.code === 'image.generator_missing_sections') {
    const missing = (problem as MissingSectionsIssue).missingSections;
    const labels = missing.map((section) => PROFILE_SECTION_LABEL[section]).join(', ');
    return { ok: false, message: `Preencha no perfil do site: ${labels}.` };
  }
  return { ok: false, message: IMAGE_MESSAGES[problem?.code ?? ''] ?? IMAGE_FAILED };
}
