'use client';

import { ATTACHMENT_MAX_LENGTH, ATTACHMENTS_MAX_COUNT } from '@orakel/generator-contract';
import { useId, useRef, useState, useTransition } from 'react';
import { TbTrash } from 'react-icons/tb';
import * as z from 'zod';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import { SchemaForm, type FieldProps } from '@/components/forms/SchemaForm';
import { ActionAlert, pushSuccess } from '@/components/shared/ActionFeedback.tsx';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import ConfirmDialog, { dangerConfirmButtonProps } from '@/components/shared/ConfirmDialog.tsx';
import { EmptyState } from '@/components/shared/EmptyState';
import { IconButton } from '@/components/shared/IconButton';
import { SECTION_HINT_CLASS, SECTION_TITLE_CLASS } from '@/components/shared/sectionText.ts';
import Alert from '@/components/ui/Alert';
import Card from '@/components/ui/Card';
import Input from '@/components/ui/Input';
import Tag from '@/components/ui/Tag';
import Upload from '@/components/ui/Upload';
import {
  ATTACHMENT_FILE_EXTENSIONS,
  hasAttachmentFileExtension,
} from '@/domain/briefs/attachment-files.ts';

// Anexos da pauta (workspace#169, R2): anotação, link ou texto de referência, sempre texto. Com
// `canEdit` (pauta que aguarda e `content.write`), cada anexo tem "Remover" (com confirmação) e
// o cartão de baixo acrescenta um anexo digitado (o `SchemaForm` em cartão, como o "Devolver ao
// editor" da revisão) ou um arquivo `.txt`/`.md` pelo `Upload` do Ecme. O arquivo é lido no
// navegador e vai como texto de referência com o nome dele; não é guardado. Extensão e teto de
// caracteres são conferidos antes do envio, e o domínio confere de novo. Recusas vão para o
// `ActionAlert` do cartão; sucesso, para o toast. Com o máximo de anexos, os dois cartões de
// acréscimo dão lugar ao aviso do motivo. Sem `canEdit`, só a leitura.

export type BriefAttachmentKind = 'note' | 'link' | 'reference';

export type BriefAttachmentView = {
  id: number;
  kind: BriefAttachmentKind;
  value: string;
  fileName: string | null;
};

export const ATTACHMENT_KIND_LABEL: Record<BriefAttachmentKind, string> = {
  note: 'Anotação',
  link: 'Link',
  reference: 'Texto de referência',
};

const AttachmentSchema = z.object({
  kind: z.enum(['note', 'link', 'reference'], { error: 'Escolha o tipo do anexo' }),
  value: z
    .string()
    .trim()
    .min(1, 'Informe o conteúdo do anexo')
    .max(
      ATTACHMENT_MAX_LENGTH,
      `O anexo passa de ${formatCount(ATTACHMENT_MAX_LENGTH)} caracteres`,
    ),
});

const LABELS = {
  kind: 'Tipo',
  value: 'Conteúdo',
  'kind=note': ATTACHMENT_KIND_LABEL.note,
  'kind=link': ATTACHMENT_KIND_LABEL.link,
  'kind=reference': ATTACHMENT_KIND_LABEL.reference,
};

const HINTS = {
  value: `A anotação, o link (http:// ou https://) ou o texto, até ${formatCount(ATTACHMENT_MAX_LENGTH)} caracteres.`,
};

/** UTF-8 usa até 4 bytes por caractere: acima disso, o arquivo passa do teto com certeza. */
const MAX_FILE_BYTES = ATTACHMENT_MAX_LENGTH * 4;

const EXTENSIONS = ATTACHMENT_FILE_EXTENSIONS.join(' ou ');

function formatCount(value: number): string {
  return value.toLocaleString('pt-BR');
}

/** Conteúdo em várias linhas, no `Input` de texto longo do Ecme. */
function ValueField({ id, ref, value, onChange, invalid, required, describedBy }: FieldProps) {
  return (
    <Input
      textArea
      id={id}
      ref={(element) => ref(element instanceof HTMLElement ? element : null)}
      rows={4}
      aria-invalid={invalid}
      aria-required={required || undefined}
      aria-describedby={describedBy}
      value={typeof value === 'string' ? value : ''}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

const FIELDS = { value: (props: FieldProps) => <ValueField {...props} /> };

/** O texto do arquivo, ou o motivo da recusa. */
async function readAttachmentFile(
  file: File,
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  if (!hasAttachmentFileExtension(file.name)) {
    return { ok: false, message: `“${file.name}” não é ${EXTENSIONS}: envie um arquivo de texto.` };
  }
  const tooLong = {
    ok: false as const,
    message: `“${file.name}” passa de ${formatCount(ATTACHMENT_MAX_LENGTH)} caracteres.`,
  };
  if (file.size > MAX_FILE_BYTES) return tooLong;
  const text = (await file.text()).trim();
  if (text === '') return { ok: false, message: `“${file.name}” está vazio.` };
  if (text.length > ATTACHMENT_MAX_LENGTH) return tooLong;
  return { ok: true, text };
}

function AttachmentValue({ attachment }: { attachment: BriefAttachmentView }) {
  if (attachment.kind === 'link') {
    return (
      <a
        href={attachment.value}
        target="_blank"
        rel="noopener noreferrer"
        className="font-semibold wrap-anywhere underline underline-offset-4 hover:text-primary"
      >
        {attachment.value}
      </a>
    );
  }
  return <p className="whitespace-pre-wrap wrap-anywhere">{attachment.value}</p>;
}

export function BriefAttachments({
  attachments,
  canEdit,
  add,
  remove,
}: {
  /** Anexos na ordem em que foram acrescentados. */
  attachments: readonly BriefAttachmentView[];
  /** Pauta que aguarda e `content.write`: acrescentar e remover. */
  canEdit: boolean;
  add: (value: unknown) => Promise<EntityFormResult>;
  remove: (attachmentId: number) => Promise<ActionResult>;
}) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [removing, setRemoving] = useState<BriefAttachmentView | null>(null);
  /** Remonta o formulário depois de acrescentar: os campos voltam a vazio. */
  const [formKey, setFormKey] = useState(0);
  const listRef = useRef<HTMLElement>(null);
  const confirmed = useRef(false);
  const full = attachments.length >= ATTACHMENTS_MAX_COUNT;

  const confirmRemove = () => {
    const target = removing;
    confirmed.current = true;
    setRemoving(null);
    if (target === null) return;
    setError(null);
    startTransition(async () => {
      const result = await remove(target.id);
      if (result.ok) pushSuccess(result.message);
      else setError(result.message);
    });
  };

  const sendFile = (file: File | undefined) => {
    if (file === undefined) return;
    setFileError(null);
    startTransition(async () => {
      const read = await readAttachmentFile(file);
      if (!read.ok) {
        setFileError(read.message);
        return;
      }
      const result = await add({ kind: 'reference', value: read.text, fileName: file.name });
      if (result.ok) pushSuccess(result.message);
      else setFileError(result.issues[0]?.message ?? result.message);
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <section
          ref={listRef}
          tabIndex={-1}
          aria-labelledby={`${id}-title`}
          className="flex flex-col gap-4 outline-none"
        >
          <div>
            <h2 id={`${id}-title`} className={SECTION_TITLE_CLASS}>
              Anexos
            </h2>
            <p className={SECTION_HINT_CLASS}>
              Material de apoio para a pesquisa do artigo: {attachments.length} de{' '}
              {ATTACHMENTS_MAX_COUNT}.
            </p>
          </div>
          <ActionAlert error={error} />
          {attachments.length === 0 ? (
            <EmptyState>Nenhum anexo nesta pauta.</EmptyState>
          ) : (
            <ul className="flex flex-col divide-y divide-gray-200 dark:divide-gray-700">
              {attachments.map((attachment) => {
                const label = attachment.fileName ?? ATTACHMENT_KIND_LABEL[attachment.kind];
                return (
                  <li key={attachment.id} className="flex items-start gap-3 py-3 first:pt-0">
                    <div className="flex min-w-0 flex-1 flex-col gap-2 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <Tag>{ATTACHMENT_KIND_LABEL[attachment.kind]}</Tag>
                        {attachment.fileName !== null && (
                          <span className="font-semibold wrap-anywhere text-gray-900 dark:text-gray-100">
                            {attachment.fileName}
                          </span>
                        )}
                      </div>
                      <AttachmentValue attachment={attachment} />
                    </div>
                    {canEdit && (
                      <IconButton
                        label={`Remover ${label}`}
                        icon={<TbTrash />}
                        disabled={pending}
                        onClick={() => setRemoving(attachment)}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </Card>

      {canEdit && full && (
        <Alert type="info" showIcon duration={0}>
          <p className="text-sm">
            A pauta já tem o máximo de {ATTACHMENTS_MAX_COUNT} anexos: remova um para acrescentar
            outro.
          </p>
        </Alert>
      )}

      {canEdit && !full && (
        <>
          <SchemaForm
            key={formKey}
            schema={AttachmentSchema}
            defaultValues={{ kind: 'note', value: '' }}
            labels={LABELS}
            hints={HINTS}
            fields={FIELDS}
            card={{
              intro: <h2 className={SECTION_TITLE_CLASS}>Acrescentar anotação, link ou texto</h2>,
            }}
            submitLabel="Acrescentar"
            pendingLabel="Acrescentando…"
            onSubmit={async (value) => {
              const result = await add(value);
              if (!result.ok) {
                return result.issues.length > 0
                  ? result.issues
                  : [{ path: [], message: result.message }];
              }
              setFormKey((key) => key + 1);
              return { success: result.message };
            }}
          />
          <Card>
            <div className="flex flex-col gap-4">
              <div>
                <h2 id={`${id}-file-title`} className={SECTION_TITLE_CLASS}>
                  Enviar arquivo
                </h2>
                <p className={SECTION_HINT_CLASS}>
                  O conteúdo de um arquivo {EXTENSIONS} entra como texto de referência, com o nome
                  do arquivo; o arquivo em si não é guardado.
                </p>
              </div>
              <ActionAlert error={fileError} />
              <Upload
                draggable
                uploadLimit={1}
                accept={ATTACHMENT_FILE_EXTENSIONS.join(',')}
                showList={false}
                disabled={pending}
                className="bg-gray-100 dark:bg-transparent"
                onChange={(files) => sendFile(files.at(-1))}
              >
                <div className="my-4 text-center">
                  <p className="font-semibold">
                    <span className="text-gray-800 dark:text-white">Solte o arquivo aqui ou </span>
                    <span className="text-primary dark:text-primary-mild">
                      escolha no computador
                    </span>
                  </p>
                  <p className="mt-1 font-semibold text-gray-600 dark:text-gray-300">
                    {EXTENSIONS}, até {formatCount(ATTACHMENT_MAX_LENGTH)} caracteres
                  </p>
                </div>
              </Upload>
            </div>
          </Card>
        </>
      )}

      <ConfirmDialog
        isOpen={removing !== null}
        type="danger"
        title={`Remover ${removing?.fileName ?? (removing ? ATTACHMENT_KIND_LABEL[removing.kind].toLowerCase() : '')}?`}
        confirmText="Remover"
        confirmButtonProps={dangerConfirmButtonProps}
        onCancel={() => setRemoving(null)}
        onConfirm={confirmRemove}
        onAfterClose={() => {
          if (!confirmed.current) return;
          confirmed.current = false;
          listRef.current?.focus();
        }}
      >
        <p>O anexo sai da pauta e não pode ser recuperado.</p>
      </ConfirmDialog>
    </div>
  );
}
