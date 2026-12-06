'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import ConfirmDialog from '@/components/shared/ConfirmDialog.tsx';
import { usePolling } from '@/components/shared/usePolling.ts';
import Button from '@/components/ui/Button';
import { FormContainer, FormItem } from '@/components/ui/Form';
import Input from '@/components/ui/Input';

import type { ImageRequestActions, ImageRequestInput } from './imageRequestActions.ts';

// "Pedir outra imagem" de um campo de mídia do editor de conteúdo (platform#1204, workspace#173
// R5). O botão abre o ConfirmDialog do Ecme com o comentário obrigatório, no molde do
// `PauseSiteDialog`; confirmado, o diálogo fecha, o foco volta ao botão e a espera fica no
// próprio campo: primeiro o motor gera e grava a imagem (`request`), depois o envio é lido por
// chave até pronta ou recusada (`status`), no padrão do `UploadQueue`, com o mesmo prazo.
// Pronta, `onReady` troca a imagem e o texto alternativo no formulário; nada é gravado até
// salvar. Falha, recusa ou prazo esgotado deixam a imagem atual e dizem por quê. Um único
// `role="status"` anuncia a espera e o desfecho.

type State =
  | { kind: 'idle' }
  | { kind: 'requesting' }
  | { kind: 'processing'; uploadKey: string; alt: string; deadline: number }
  | { kind: 'done' }
  | { kind: 'failed'; message: string };

const KEEP = 'A imagem atual continua.';

function statusText(state: State): string {
  switch (state.kind) {
    case 'idle':
      return '';
    case 'requesting':
      return 'Gerando outra imagem…';
    case 'processing':
      return 'Preparando a imagem nova…';
    case 'done':
      return 'Imagem trocada. Salve para manter a troca.';
    case 'failed':
      return `${state.message} ${KEEP}`;
  }
}

export function ImageRequest({
  label,
  actions,
  context,
  onReady,
  pollMs = 2000,
  timeoutMs = 120_000,
}: {
  /** Rótulo do campo ("Capa", "Mídia"), no título do diálogo. */
  label: string;
  actions: ImageRequestActions;
  /** Título e texto alternativo atuais, lidos do formulário no envio. */
  context: () => Omit<ImageRequestInput, 'comment'>;
  /** A mídia nova ficou pronta: troque a imagem e o texto alternativo do campo. */
  onReady: (mediaId: number, alt: string) => void;
  pollMs?: number;
  timeoutMs?: number;
}) {
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<State>({ kind: 'idle' });
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // Saindo do editor durante a espera, a resposta não tem mais campo para trocar.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A consulta lê as actions e o `onReady` mais recentes sem reiniciar o timer a cada render do
  // editor (o campo é redesenhado a cada tecla).
  const latest = useRef({ actions, onReady });
  useEffect(() => {
    latest.current = { actions, onReady };
  });

  const busy = state.kind === 'requesting' || state.kind === 'processing';

  const confirm = () => {
    const text = comment.trim();
    if (text === '') {
      setError('Escreva o que a imagem nova deve mostrar');
      field.current?.focus();
      return;
    }
    setOpen(false);
    setState({ kind: 'requesting' });
    void actions
      .request({ ...context(), comment: text })
      .then((result) => {
        if (!mounted.current) return;
        setState(
          result.ok
            ? {
                kind: 'processing',
                uploadKey: result.uploadKey,
                alt: result.alt,
                deadline: Date.now() + timeoutMs,
              }
            : { kind: 'failed', message: result.message },
        );
      })
      .catch(() => {
        if (mounted.current) {
          setState({ kind: 'failed', message: 'Não foi possível pedir a imagem. Tente de novo.' });
        }
      });
  };

  const uploadKey = state.kind === 'processing' ? state.uploadKey : '';
  const alt = state.kind === 'processing' ? state.alt : '';
  const deadline = state.kind === 'processing' ? state.deadline : 0;
  const poll = useCallback(
    () =>
      latest.current.actions.status([uploadKey]).then((states) => {
        if (!mounted.current) return;
        const found = states?.find((upload) => upload.uploadKey === uploadKey);
        if (found?.status === 'pronta' && found.mediaId !== null) {
          latest.current.onReady(found.mediaId, alt);
          setState({ kind: 'done' });
        } else if (found?.status === 'recusada') {
          setState({
            kind: 'failed',
            message: `A imagem nova foi recusada: ${found.reason ?? 'sem motivo informado'}.`,
          });
        } else if (Date.now() > deadline) {
          setState({
            kind: 'failed',
            message: 'A imagem nova ainda não ficou pronta. Tente de novo mais tarde.',
          });
        }
      }),
    [uploadKey, alt, deadline],
  );
  usePolling(state.kind === 'processing', poll, pollMs);

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        size="sm"
        aria-haspopup="dialog"
        // `aria-disabled`, não `disabled`, durante a espera: o foco volta a este botão quando o
        // diálogo fecha, e um botão desabilitado não o recebe.
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return;
          setComment('');
          setError(null);
          setOpen(true);
        }}
      >
        {busy ? 'Pedindo imagem…' : 'Pedir outra imagem'}
      </Button>
      {/* `order-last`: no grupo do campo (flex), o aviso fica depois de todos os botões. */}
      <p
        role="status"
        className={state.kind === 'failed' ? 'text-error order-last text-sm' : 'order-last text-sm'}
      >
        {statusText(state)}
      </p>
      <ConfirmDialog
        isOpen={open}
        type="info"
        title={`Pedir outra imagem para ${label}?`}
        confirmText="Pedir imagem"
        onCancel={() => setOpen(false)}
        onConfirm={confirm}
        onAfterClose={() => trigger.current?.focus()}
      >
        <p className="mb-4">
          O motor cria uma imagem nova a partir do comentário, com um texto alternativo novo. Ela
          entra no lugar da atual, e a troca só vale quando você salvar.
        </p>
        <FormContainer>
          <FormItem
            label="Comentário"
            asterisk
            className="mb-0"
            invalid={error !== null}
            errorMessage={error ?? undefined}
          >
            <Input
              ref={field}
              textArea
              rows={3}
              required
              value={comment}
              onChange={(event) => {
                setComment(event.target.value);
                if (error !== null) setError(null);
              }}
            />
          </FormItem>
        </FormContainer>
      </ConfirmDialog>
    </>
  );
}
