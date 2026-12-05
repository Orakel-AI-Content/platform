import {
  ContentSchema,
  FaqBlockSchema,
  ImageBlockSchema,
  QuoteBlockSchema,
  TextBlockSchema,
  TocBlockSchema,
  type Block,
  type Content,
} from '@orakel/content-model/v1';
import * as z from 'zod';

import type { ContentEdit } from '@/domain/content/contents.ts';

import { clean, emptyValue } from '@/components/forms/schemaWalk.ts';
import type { FormActionResult } from '@/components/shared/actionResult.ts';

// Valores do editor de conteúdo (#45): metadados pelo schema do conteúdo e cada bloco pelo
// schema do seu tipo. Bloco novo vai com `new: true` e sem `n` (o servidor numera).

/**
 * Metadados: o conteúdo sem ID e sem blocos. O título vem antes do slug (#590): a ordem das
 * chaves é a ordem da tela, e o slug nasce do título. Lê o `shape` porque o `ContentSchema` tem
 * refinamento e o Zod recusa `.omit()` nele. O texto alternativo da capa (`coverAlt`, #1193) vem
 * logo depois da capa; o refinamento que o liga à capa fica de fora e é tratado no envio
 * (`ContentEditorSchema`).
 */
const META_EXCLUDED = new Set(['id', 'blocks']);
const { kind, title, slug, ...rest } = ContentSchema.shape;
const meta = Object.fromEntries(
  Object.entries(rest).filter(([key]) => !META_EXCLUDED.has(key)),
) as Omit<typeof rest, 'id' | 'blocks'>;
export const ContentMetaSchema = z.object({ kind, title, slug, ...meta });

/**
 * Slug a partir do título (#590), na regra do `SlugSchema`: sem acentos (NFD sem as marcas),
 * minúsculas, cada trecho fora de `a-z0-9` vira um hífen e as pontas ficam sem hífen.
 */
export const slugFromTitle = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export const BLOCK_SCHEMAS: Record<Block['type'], z.ZodType> = {
  text: TextBlockSchema,
  toc: TocBlockSchema,
  quote: QuoteBlockSchema,
  image: ImageBlockSchema,
  faq: FaqBlockSchema,
};

export const isBlockType = (type: unknown): type is Block['type'] =>
  typeof type === 'string' && Object.hasOwn(BLOCK_SCHEMAS, type);

type Raw = Record<string, unknown>;

/** Bloco do editor: validado pelo schema do tipo; o `n` provisório só serve para validar. */
const EditorBlockSchema = z.looseObject({ type: z.string() }).superRefine((block, ctx) => {
  if (!isBlockType(block.type)) {
    ctx.addIssue({ code: 'custom', path: ['type'], message: 'Tipo de bloco desconhecido' });
    return;
  }
  const raw: Raw = { ...block, n: typeof block.n === 'number' ? block.n : 1 };
  delete raw.new;
  const parsed = BLOCK_SCHEMAS[block.type].safeParse(raw);
  if (parsed.success) return;
  for (const issue of parsed.error.issues) {
    ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  }
});

/**
 * Schema do formulário inteiro (resolver do react-hook-form). Sem capa, o texto alternativo dela
 * não vai (#1193): o `ContentSchema` o recusa sem capa, e tirar a capa limpa o texto.
 */
export const ContentEditorSchema = z
  .unknown()
  .transform((value) => {
    const record = (value ?? {}) as Raw;
    const blocks = Array.isArray(record.blocks) ? (record.blocks as Raw[]) : [];
    const meta = clean(ContentMetaSchema, record) as Raw;
    if (meta.coverMediaId === undefined) delete meta.coverAlt;
    return {
      ...meta,
      blocks: blocks.map((block) =>
        isBlockType(block.type) ? clean(BLOCK_SCHEMAS[block.type], block) : block,
      ),
    };
  })
  .pipe(
    ContentMetaSchema.extend({
      blocks: z.array(EditorBlockSchema).min(1, 'Adicione ao menos um bloco'),
    }),
  ) as unknown as z.ZodType<ContentEdit>;

/** Bloco novo do tipo escolhido, com os valores iniciais do schema. */
export function newBlock(type: Block['type']): Raw {
  const value = emptyValue(BLOCK_SCHEMAS[type]) as Raw;
  delete value.n;
  return { ...value, type, new: true };
}

const isRecord = (value: unknown): value is Raw =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Vazio da tela: `undefined` (a capa sem mídia), `''`, número vazio, lista vazia ou objeto só
 * com vazios (o SEO em branco). A chave fica: a comparação de "alterado" conta as chaves.
 */
const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === '' ||
  (typeof value === 'number' && Number.isNaN(value)) ||
  (Array.isArray(value) && value.length === 0) ||
  (isRecord(value) && Object.values(value).every(isEmpty));

/**
 * Valores para reiniciar o editor com a versão salva (#109, #110): a versão vem sem os
 * campos que `clean` esvaziou (descrição, SEO, legenda…), e os campos da tela voltariam a se
 * registrar com `''` — o formulário pareceria alterado logo depois de salvar. Onde a versão
 * salva não traz o campo e o envio tinha um valor vazio, o vazio fica; o resto é da versão
 * salva (inclusive o `n` dos blocos novos, sem o `new`).
 */
export function savedFormValues(saved: unknown, sent: unknown): unknown {
  if (Array.isArray(saved)) {
    return Array.isArray(sent) && sent.length === saved.length
      ? saved.map((item, index) => savedFormValues(item, sent[index]))
      : saved;
  }
  if (!isRecord(saved)) return saved;
  const result: Raw = { ...saved };
  if (isRecord(sent)) {
    for (const [key, value] of Object.entries(sent)) {
      if (saved[key] === undefined) {
        if (isEmpty(value)) result[key] = value;
      } else {
        result[key] = savedFormValues(saved[key], value);
      }
    }
  }
  return result;
}

/** Retorno das Server Actions do editor (serializável; `path` aponta o campo). */
export type ContentFormIssue = { path: (string | number)[]; message: string };
type ContentForm = FormActionResult<ContentFormIssue>;
export type ContentFormResult =
  | (Extract<ContentForm, { ok: true }> & {
      id: number;
      /** Na edição, a versão recém-salva relida do servidor (blocos novos com o `n` dele). */
      saved?: Omit<Content, 'id'>;
    })
  | Extract<ContentForm, { ok: false }>;
