'use client';

import { PROFILE_SECTION_MAX_LENGTH } from '@orakel/generator-contract';
import { useRouter } from 'next/navigation';
import * as z from 'zod';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import {
  SchemaForm,
  type FieldProps,
  type SchemaFormIssue,
  type SchemaFormSection,
} from '@/components/forms/SchemaForm';
import Input from '@/components/ui/Input';

import { PROFILE_SECTION_LABEL } from './generationResult.ts';

// Perfil do site (workspace#165, R1 e R3): a descrição curta, as cinco seções que a geração lê e
// a ficha de fatos, sempre digitada à mão (sem nenhuma ação de IA). Cada seção é um cartão com
// âncora `#secao-<id>`, o id do contrato, para outras telas apontarem para ela. Texto puro, que
// vai ao motor como está; os tetos e a permissão ficam no domínio, o schema só antecipa o teto.

/** Campo opcional: seção vazia é seção não preenchida, não erro. */
const text = z
  .string()
  .max(PROFILE_SECTION_MAX_LENGTH, `Use até ${PROFILE_SECTION_MAX_LENGTH} caracteres`)
  .optional();

const SiteProfileSchema = z.object({
  description: text,
  themeAudience: text,
  editorialStyle: text,
  seo: text,
  monetization: text,
  visualStyle: text,
  factResponsible: text,
  factContact: text,
  factServices: text,
});

type SiteProfileField = keyof z.infer<typeof SiteProfileSchema>;

/** Seções na ordem da tela: descrição no topo, as do contrato e a ficha de fatos por último. */
export const SITE_PROFILE_SECTIONS: SchemaFormSection[] = [
  { id: 'description', title: 'Descrição curta', paths: ['description'] },
  { id: 'theme_audience', title: PROFILE_SECTION_LABEL.theme_audience, paths: ['themeAudience'] },
  {
    id: 'editorial_style',
    title: PROFILE_SECTION_LABEL.editorial_style,
    paths: ['editorialStyle'],
  },
  { id: 'seo', title: PROFILE_SECTION_LABEL.seo, paths: ['seo'] },
  { id: 'monetization', title: PROFILE_SECTION_LABEL.monetization, paths: ['monetization'] },
  { id: 'visual_style', title: PROFILE_SECTION_LABEL.visual_style, paths: ['visualStyle'] },
  {
    id: 'fact_sheet',
    title: PROFILE_SECTION_LABEL.fact_sheet,
    paths: ['factResponsible', 'factContact', 'factServices'],
  },
];

const LABELS: Record<SiteProfileField, string> = {
  description: 'Descrição curta',
  themeAudience: 'Tema e público',
  editorialStyle: 'Linha editorial e estilo',
  seo: 'SEO',
  monetization: 'Monetização',
  visualStyle: 'Estilo visual',
  factResponsible: 'Responsável',
  factContact: 'Contato',
  factServices: 'Serviços usados',
};

const HINTS: Record<SiteProfileField, string> = {
  description: 'Poucas linhas sobre o site. Fica com o perfil e não vai para as outras gerações.',
  themeAudience: 'Do que o site trata e para quem escreve.',
  editorialStyle: 'Tom, voz, formatos e o que evitar.',
  seo: 'Termos, intenções de busca e regras de título e descrição.',
  monetization: 'Como o site ganha dinheiro e o que isso muda nos textos.',
  visualStyle: 'Cores, tipografia e o estilo das imagens.',
  factResponsible: 'Quem responde pelo site. Só entra na geração com os três campos preenchidos.',
  factContact: 'Como falar com o responsável.',
  factServices: 'Serviços de terceiros que o site usa (análise, anúncios, formulários).',
};

/** Linhas de cada campo: a descrição e a ficha são curtas; as seções, longas. */
const ROWS: Record<SiteProfileField, number> = {
  description: 3,
  themeAudience: 8,
  editorialStyle: 12,
  seo: 8,
  monetization: 6,
  visualStyle: 6,
  factResponsible: 2,
  factContact: 2,
  factServices: 4,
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
  rows,
}: FieldProps & { rows: number }) {
  return (
    <Input
      textArea
      id={id}
      // O `ref` do Input do Ecme também admite um componente; o foco do erro só precisa do DOM.
      ref={(element) => ref(element instanceof HTMLElement ? element : null)}
      rows={rows}
      readOnly={readOnly}
      aria-invalid={invalid}
      aria-required={required || undefined}
      aria-describedby={describedBy}
      value={typeof value === 'string' ? value : ''}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

const FIELDS = Object.fromEntries(
  (Object.keys(ROWS) as SiteProfileField[]).map((field) => [
    field,
    (props: FieldProps) => <TextAreaField {...props} rows={ROWS[field]} />,
  ]),
);

/**
 * A ficha inteira acima do teto volta do domínio em `factSheet`, que não é campo: o erro vai
 * para o primeiro campo da ficha, para aparecer (e receber o foco) na seção dela.
 */
function toFormIssues(issues: readonly SchemaFormIssue[]): SchemaFormIssue[] {
  return issues.map((issue) =>
    issue.path[0] === 'factSheet' ? { ...issue, path: ['factResponsible'] } : issue,
  );
}

export function SiteProfileForm({
  defaultValues,
  action,
  backHref,
  contentClassName,
}: {
  defaultValues: Record<SiteProfileField, string>;
  action: (value: unknown) => Promise<EntityFormResult>;
  /** Tela anterior da trilha (a página do site): destino de "Voltar". */
  backHref: string;
  /** Largura da coluna de cartões e da barra, dada pela página (`form-width`). */
  contentClassName?: string;
}) {
  const router = useRouter();
  return (
    <SchemaForm
      schema={SiteProfileSchema}
      defaultValues={defaultValues}
      labels={LABELS}
      hints={HINTS}
      fields={FIELDS}
      sections={SITE_PROFILE_SECTIONS}
      actionBar={{ kind: 'edit', href: backHref }}
      contentClassName={contentClassName}
      submitLabel="Salvar"
      pendingLabel="Salvando…"
      onSubmit={async (value) => {
        const result = await action(value);
        if (!result.ok) {
          return result.issues.length > 0
            ? toFormIssues(result.issues)
            : [{ path: [], message: result.message }];
        }
        router.refresh();
        return { success: result.message };
      }}
    />
  );
}
