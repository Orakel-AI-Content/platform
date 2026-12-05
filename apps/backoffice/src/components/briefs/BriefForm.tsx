'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as z from 'zod';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import type { PickerOption } from '@/components/forms/PickerFields';
import { SchemaForm } from '@/components/forms/SchemaForm';
import { authorField } from '@/components/generation/GenerationForm';
import { pushSuccess } from '@/components/shared/ActionFeedback.tsx';
import Alert from '@/components/ui/Alert';
import Card from '@/components/ui/Card';

// Cadastro e edição de uma pauta da fila (workspace#169, R1 e R2): tema e autor do site, no
// formulário de tela, no molde do `ExtraInstructionsForm` e dos formulários de autor. Tema
// vazio, autor de outro site, pauta que já não aguarda e permissão: o domínio recusa, e o erro
// volta no campo ou no resumo. Ao salvar, volta para a fila com o aviso no toast.

const BriefSchema = z.object({
  topic: z.string().trim().min(1, 'Informe o tema'),
  authorId: z.number({ error: 'Escolha o autor' }).int(),
});

const LABELS = { topic: 'Tema', authorId: 'Autor' };
const HINTS = {
  topic: 'O assunto do artigo, como numa pauta de redação.',
  authorId: 'Quem assina o artigo desta pauta.',
};

export type BriefFormValues = { topic: string; authorId: number | undefined };

export function BriefForm({
  mode,
  siteId,
  authors,
  defaultValues,
  action,
  contentClassName,
}: {
  mode: 'create' | 'edit';
  siteId: string;
  /** Autores do site (`readAuthors`), as opções do campo. */
  authors: readonly PickerOption[];
  defaultValues: BriefFormValues;
  action: (value: unknown) => Promise<EntityFormResult>;
  /** Largura da coluna de cartões e da barra, dada pela página (`form-width`). */
  contentClassName?: string;
}) {
  const router = useRouter();
  const list = `/sites/${siteId}/pautas`;

  if (authors.length === 0) {
    return (
      <div className={contentClassName}>
        <Card>
          <Alert type="warning" showIcon duration={0}>
            <p className="text-sm">
              Cadastre um autor no site antes de cadastrar pautas:{' '}
              <Link
                href={`/sites/${siteId}/autores`}
                className="font-semibold underline underline-offset-4 hover:text-primary"
              >
                Autores
              </Link>
              .
            </p>
          </Alert>
        </Card>
      </div>
    );
  }

  const initial =
    defaultValues.authorId === undefined && authors.length === 1
      ? { ...defaultValues, authorId: authors[0]?.id }
      : defaultValues;

  return (
    <SchemaForm
      schema={BriefSchema}
      defaultValues={initial}
      labels={LABELS}
      hints={HINTS}
      fields={{ authorId: authorField(authors) }}
      actionBar={{ kind: mode, href: list }}
      contentClassName={contentClassName}
      submitLabel={mode === 'create' ? 'Criar' : 'Salvar'}
      pendingLabel={mode === 'create' ? 'Criando…' : 'Salvando…'}
      onSubmit={async (value) => {
        const result = await action(value);
        if (!result.ok) {
          return result.issues.length > 0 ? result.issues : [{ path: [], message: result.message }];
        }
        // O toast vive no layout raiz: o aviso continua na fila para onde a tela volta.
        pushSuccess(result.message);
        router.push(list);
        router.refresh();
      }}
    />
  );
}
