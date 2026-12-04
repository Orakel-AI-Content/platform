'use client';

import {
  PROFILE_SECTION_MAX_LENGTH,
  PROPOSED_PROFILE_SECTION_IDS,
  type ProposedProfileSectionId,
  type SiteProfileRecipeOutput,
} from '@orakel/generator-contract';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import * as z from 'zod';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import {
  SchemaForm,
  type FieldProps,
  type SchemaFormIssue,
  type SchemaFormSection,
  type SchemaFormValueHelpers,
} from '@/components/forms/SchemaForm';
import { Button } from '@/components/ui/Button';
import Checkbox from '@/components/ui/Checkbox';
import Input from '@/components/ui/Input';

import { GenerationDrawer } from './GenerationDrawer.tsx';
import {
  PROFILE_SECTION_LABEL,
  type AdjustRequest,
  type GenerationResult,
} from './generationResult.ts';

// Perfil do site (workspace#165, R1 a R3): a descrição curta, as cinco seções que a geração lê e
// a ficha de fatos, sempre digitada à mão. Cada seção é um cartão com âncora `#secao-<id>`, o id
// do contrato, para outras telas apontarem para ela. Texto puro, que vai ao motor como está; os
// tetos e a permissão ficam no domínio, o schema só antecipa o teto.
// "Propor com IA" (platform#1112) abre o painel comum com a proposta das cinco seções a partir
// da descrição digitada; a pessoa marca quais aplicar e, ao aceitar, só essas vão para os campos,
// que continuam editáveis. Nada é gravado até "Salvar", e a ficha de fatos nunca é tocada.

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

/** Campo do formulário de cada seção que a IA propõe; a ficha de fatos não está aqui. */
const PROPOSED_FIELD: Record<ProposedProfileSectionId, SiteProfileField> = {
  theme_audience: 'themeAudience',
  editorial_style: 'editorialStyle',
  seo: 'seo',
  monetization: 'monetization',
  visual_style: 'visualStyle',
};

const NO_DESCRIPTION = 'Escreva a descrição curta para a IA propor as seções.';

type Proposal = GenerationResult<SiteProfileRecipeOutput>;

/** Ações de "Propor com IA", ligadas ao site pela página. */
export type SiteProfileProposeActions = {
  generate: (description: string) => Promise<Proposal>;
  adjust: (
    description: string,
    request: AdjustRequest<SiteProfileRecipeOutput>,
  ) => Promise<Proposal>;
};

/**
 * "Propor com IA" no topo do formulário: sem descrição, o painel não abre e o campo dela mostra
 * o erro; com ela, a descrição do momento vai em cada pedido. Cada proposta nova chega com as
 * cinco seções marcadas, e aceitar escreve só as marcadas nos campos.
 */
function ProposeWithAi({
  helpers,
  actions,
}: {
  helpers: SchemaFormValueHelpers;
  actions: SiteProfileProposeActions;
}) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<ProposedProfileSectionId>>(new Set());

  const selectAllOnSuccess = (result: Proposal) => {
    if (result.ok) setSelected(new Set(PROPOSED_PROFILE_SECTION_IDS));
    return result;
  };

  const openDrawer = () => {
    const value = helpers.getValue('description');
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '') {
      helpers.setError('description', NO_DESCRIPTION);
      return;
    }
    setDescription(text);
    setOpen(true);
  };

  const toggle = (id: ProposedProfileSectionId, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return (
    <div>
      <Button type="button" disabled={helpers.pending} onClick={openDrawer}>
        Propor com IA
      </Button>
      <GenerationDrawer<SiteProfileRecipeOutput>
        isOpen={open}
        title="Propor o perfil com IA"
        generate={async () => selectAllOnSuccess(await actions.generate(description))}
        adjust={async (request) => selectAllOnSuccess(await actions.adjust(description, request))}
        onAccept={(output) => {
          helpers.setValues(
            Object.fromEntries(
              PROPOSED_PROFILE_SECTION_IDS.filter(
                (id) => selected.has(id) && output[id] !== undefined,
              ).map((id) => [PROPOSED_FIELD[id], output[id]]),
            ),
          );
        }}
        onClose={() => setOpen(false)}
        renderOutput={(output) => (
          <div className="flex flex-col gap-4">
            <p>Marque as seções que vão para o formulário.</p>
            {PROPOSED_PROFILE_SECTION_IDS.map((id) => (
              <div key={id} className="flex flex-col gap-1">
                <Checkbox checked={selected.has(id)} onChange={(checked) => toggle(id, checked)}>
                  <span className="font-semibold">{PROFILE_SECTION_LABEL[id]}</span>
                </Checkbox>
                <p className="whitespace-pre-wrap">{output[id]}</p>
              </div>
            ))}
          </div>
        )}
      />
    </div>
  );
}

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
  propose,
}: {
  defaultValues: Record<SiteProfileField, string>;
  action: (value: unknown) => Promise<EntityFormResult>;
  /** Ações de "Propor com IA" (gerar e ajustar a proposta das seções). */
  propose: SiteProfileProposeActions;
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
      toolbar={(helpers) => <ProposeWithAi helpers={helpers} actions={propose} />}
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
