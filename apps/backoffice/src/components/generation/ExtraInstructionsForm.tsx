'use client';

import { EXTRA_INSTRUCTIONS_MAX_LENGTH } from '@orakel/generator-contract';
import { useRouter } from 'next/navigation';
import * as z from 'zod';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import { SchemaForm, type FieldProps } from '@/components/forms/SchemaForm';
import Input from '@/components/ui/Input';
import type { ExtraInstructionKind } from '@/domain/generation/extra-instructions.ts';

// Instruções extras do site (workspace#166, R1): um campo por tipo de texto, com o nome do tipo
// do domínio, para a recusa voltar no campo certo. Texto puro, que vai ao motor como está;
// campo vazio é tipo sem instrução. O teto e a permissão ficam no domínio, o schema só antecipa
// o teto, que aparece na ajuda de cada campo.

const MAX = EXTRA_INSTRUCTIONS_MAX_LENGTH.toLocaleString('pt-BR');

/** Campo opcional: vazio é tipo sem instrução, não erro. */
const text = z.string().max(EXTRA_INSTRUCTIONS_MAX_LENGTH, `Use até ${MAX} caracteres`).optional();

const ExtraInstructionsSchema = z.object({
  article: text,
  author: text,
  taxonomy: text,
  policies: text,
  seo: text,
} satisfies Record<ExtraInstructionKind, typeof text>);

const LABELS: Record<ExtraInstructionKind, string> = {
  article: 'Artigo',
  author: 'Autor',
  taxonomy: 'Categorias e tags',
  policies: 'Políticas e páginas institucionais',
  seo: 'SEO',
};

const HINTS: Record<ExtraInstructionKind, string> = {
  article: `Orientações para os artigos do site. Até ${MAX} caracteres.`,
  author: `Orientações para os perfis de autor. Até ${MAX} caracteres.`,
  taxonomy: `Orientações para os nomes e descrições de categorias e tags. Até ${MAX} caracteres.`,
  policies: `Orientações para as políticas e as páginas institucionais. Até ${MAX} caracteres.`,
  seo: `Orientações para títulos, descrições e demais textos de SEO. Até ${MAX} caracteres.`,
};

function TextAreaField({
  id,
  value,
  onChange,
  invalid,
  describedBy,
  required,
  ref,
  readOnly,
}: FieldProps) {
  return (
    <Input
      textArea
      id={id}
      // O `ref` do Input do Ecme também admite um componente; o foco do erro só precisa do DOM.
      ref={(element) => ref(element instanceof HTMLElement ? element : null)}
      rows={6}
      readOnly={readOnly}
      aria-invalid={invalid}
      aria-required={required || undefined}
      aria-describedby={describedBy}
      value={typeof value === 'string' ? value : ''}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

const FIELDS = Object.fromEntries(Object.keys(LABELS).map((kind) => [kind, TextAreaField]));

export function ExtraInstructionsForm({
  defaultValues,
  action,
  backHref,
  contentClassName,
}: {
  defaultValues: Record<ExtraInstructionKind, string>;
  action: (value: unknown) => Promise<EntityFormResult>;
  /** Tela anterior da trilha (a página do site): destino de "Voltar". */
  backHref: string;
  /** Largura da coluna de cartões e da barra, dada pela página (`form-width`). */
  contentClassName?: string;
}) {
  const router = useRouter();
  return (
    <SchemaForm
      schema={ExtraInstructionsSchema}
      defaultValues={defaultValues}
      labels={LABELS}
      hints={HINTS}
      fields={FIELDS}
      actionBar={{ kind: 'edit', href: backHref }}
      contentClassName={contentClassName}
      submitLabel="Salvar"
      pendingLabel="Salvando…"
      onSubmit={async (value) => {
        const result = await action(value);
        if (!result.ok) {
          return result.issues.length > 0 ? result.issues : [{ path: [], message: result.message }];
        }
        router.refresh();
        return { success: result.message };
      }}
    />
  );
}
