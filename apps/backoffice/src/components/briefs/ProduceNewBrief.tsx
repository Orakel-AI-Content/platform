'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { TbPlayerPlay } from 'react-icons/tb';

import type { PickerOption } from '@/components/forms/PickerFields';
import { ActionAlert, pushSuccess } from '@/components/shared/ActionFeedback.tsx';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import Alert from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import Dialog from '@/components/ui/Dialog';
import { FormItem } from '@/components/ui/Form';
import Input from '@/components/ui/Input';
import Select from '@/components/ui/Select';

import { ReviewCeilingWarning } from './ReviewCeilingWarning.tsx';

// "Produzir tema novo" da tela Pautas (workspace#170, R4): o botão e o Dialog do Ecme, no molde
// do `NewReleaseDialog`, com tema e autor e, com a fila de revisão no teto, o aviso. Toda
// produção nasce de uma pauta: a ação cadastra a pauta no fim da fila e a dispara. Recusa do
// cadastro (tema vazio, autor de outro site) fica no campo ou no Alert do diálogo; recusa do
// disparo, com a pauta já cadastrada, fecha o diálogo e vai para o Alert junto do botão, e a
// pauta segue aguardando na fila. Sem autor no site, o aviso no lugar do formulário.

export type NewBriefFieldIssue = { path: (string | number)[]; message: string };

/** O retorno de `produceNewBriefAction`; `created` diz que a pauta ficou na fila sem disparo. */
export type NewBriefProductionResult =
  | Extract<ActionResult, { ok: true }>
  | { ok: false; message: string; issues: NewBriefFieldIssue[]; created?: true };

type Field = 'topic' | 'authorId';

export function ProduceNewBrief({
  siteId,
  authors,
  atCeiling,
  action,
}: {
  siteId: string;
  /** Autores do site (`readAuthors`), as opções do campo. */
  authors: readonly PickerOption[];
  /** Fila de revisão do site no teto do ritmo: o diálogo avisa. */
  atCeiling: boolean;
  action: (value: { topic: string; authorId: number }) => Promise<NewBriefProductionResult>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState('');
  const [author, setAuthor] = useState<number | undefined>();
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  /** Recusa sem campo, dentro do diálogo. */
  const [error, setError] = useState<string | null>(null);
  /** Falha do disparo com a pauta já cadastrada, fora do diálogo. */
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const openDialog = () => {
    setTopic('');
    setAuthor(authors.length === 1 ? authors[0]?.id : undefined);
    setFieldErrors({});
    setError(null);
    setDispatchError(null);
    setOpen(true);
  };
  const close = () => {
    if (!pending) setOpen(false);
  };

  const submit = () => {
    const local: Partial<Record<Field, string>> = {};
    if (topic.trim() === '') local.topic = 'Informe o tema';
    if (author === undefined) local.authorId = 'Escolha o autor';
    setFieldErrors(local);
    setError(null);
    if (author === undefined || local.topic !== undefined) return;
    startTransition(async () => {
      const result = await action({ topic, authorId: author });
      if (result.ok) {
        setOpen(false);
        pushSuccess(result.message);
        router.refresh();
        return;
      }
      if (result.created) {
        setOpen(false);
        setDispatchError(result.message);
        router.refresh();
        return;
      }
      const byField: Partial<Record<Field, string>> = {};
      const loose: string[] = [];
      for (const issue of result.issues) {
        const [key] = issue.path;
        if (key === 'topic' || key === 'authorId') byField[key] = issue.message;
        else loose.push(issue.message);
      }
      setFieldErrors(byField);
      if (Object.keys(byField).length === 0) {
        setError(loose.length > 0 ? loose.join(' ') : result.message);
      }
    });
  };

  return (
    <div className="flex flex-col items-end gap-2">
      <Button
        type="button"
        aria-haspopup="dialog"
        icon={<TbPlayerPlay className="text-xl" aria-hidden />}
        onClick={openDialog}
      >
        Produzir tema novo
      </Button>
      <ActionAlert error={dispatchError} />
      <Dialog isOpen={open} title="Produzir tema novo" onClose={close}>
        {authors.length === 0 ? (
          <Alert type="warning" showIcon duration={0}>
            <p className="text-sm">
              Cadastre um autor no site antes de produzir:{' '}
              <Link
                href={`/sites/${siteId}/autores`}
                className="font-semibold underline underline-offset-4 hover:text-primary"
              >
                Autores
              </Link>
              .
            </p>
          </Alert>
        ) : (
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <p className="mb-4">
              O tema vira uma pauta no fim da fila, e o motor começa o artigo agora, fora da rodada
              diária e mesmo com a geração pausada.
            </p>
            <FormItem
              label="Tema"
              asterisk
              invalid={fieldErrors.topic !== undefined}
              errorMessage={fieldErrors.topic}
            >
              <Input
                value={topic}
                required
                disabled={pending}
                onChange={(event) => setTopic(event.target.value)}
              />
            </FormItem>
            <FormItem
              label="Autor"
              asterisk
              invalid={fieldErrors.authorId !== undefined}
              errorMessage={fieldErrors.authorId}
            >
              <Select<PickerOption>
                options={authors}
                getOptionValue={(option) => String(option.id)}
                value={authors.find((option) => option.id === author) ?? null}
                onChange={(option) => setAuthor(option?.id)}
                isDisabled={pending}
                required
                placeholder="Escolha"
                noOptionsMessage={() => 'Nenhuma opção'}
              />
            </FormItem>
            {atCeiling && <ReviewCeilingWarning />}
            <ActionAlert error={error} className="mt-4" />
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" size="sm" disabled={pending} onClick={close}>
                Cancelar
              </Button>
              <Button type="submit" variant="solid" size="sm" loading={pending}>
                {pending ? 'Produzindo…' : 'Produzir'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
