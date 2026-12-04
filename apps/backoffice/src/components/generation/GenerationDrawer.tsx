'use client';

import { COMMENT_MAX_LENGTH } from '@orakel/generator-contract';
import Link from 'next/link';
import { useId, useRef, useState, type ReactNode } from 'react';

import { ActionAlert } from '@/components/shared/ActionFeedback.tsx';
import { SECTION_HINT_CLASS } from '@/components/shared/sectionText.ts';
import Alert from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Drawer } from '@/components/ui/Drawer';
import Input from '@/components/ui/Input';
import Spinner from '@/components/ui/Spinner';

import {
  PROFILE_SECTION_LABEL,
  type AdjustRequest,
  type GenerationResult,
} from './generationResult.ts';

// Geração assistida comum do Backoffice (workspace#184, R5): a pessoa pede, a IA propõe, a
// pessoa pede um ajuste com um comentário ou aceita. O painel é o `Drawer` do Ecme à direita;
// o foco volta ao botão que o abriu pelo `react-modal`. As ações chegam por prop (Server Actions
// da tela) e nada é gravado aqui: ao aceitar, a proposta vai para `onAccept` e a tela, que
// continua sendo quem salva, a põe no formulário. Proposta, receita e resumo dos ajustes vivem
// só enquanto o painel está aberto; o resumo devolvido em cada resposta volta no ajuste
// seguinte, e tudo some ao aceitar, descartar ou fechar.

const UNEXPECTED_FAILURE = 'Não foi possível concluir o pedido. Tente de novo.';

type Proposal<T> = Extract<GenerationResult<T>, { ok: true }>;
type Failure<T> = Exclude<GenerationResult<T>, { ok: true }>;

export type GenerationDrawerProps<T> = {
  isOpen: boolean;
  /** Título do painel, com o texto que ele gera ("Gerar descrição do autor"). */
  title: string;
  /** Pede a primeira proposta. */
  generate: () => Promise<GenerationResult<T>>;
  /** Pede uma nova proposta a partir da atual, do comentário e do resumo anterior. */
  adjust: (request: AdjustRequest<T>) => Promise<GenerationResult<T>>;
  /** Recebe a proposta aceita; o painel fecha logo depois. */
  onAccept: (output: T) => void;
  /** Fecha o painel (Descartar, Esc, fundo ou o botão de fechar, e depois de aceitar). */
  onClose: () => void;
  /** Desenha a proposta, cujo formato varia por receita. */
  renderOutput: (output: T) => ReactNode;
  /**
   * Endereço da tela "Perfil do site" (`/sites/<site>/perfil`). Com ele, cada seção ausente do
   * aviso vira link para a âncora `#secao-<id>` dela no perfil; sem ele (tela que não pertence a
   * site), o aviso só lista as seções.
   */
  profileHref?: string;
};

export function GenerationDrawer<T>({
  isOpen,
  title,
  generate,
  adjust,
  onAccept,
  onClose,
  renderOutput,
  profileHref,
}: GenerationDrawerProps<T>) {
  const commentId = useId();
  const [proposal, setProposal] = useState<Proposal<T> | null>(null);
  const [failure, setFailure] = useState<Failure<T> | null>(null);
  const [comment, setComment] = useState('');
  const [pending, setPending] = useState(false);
  const [wasOpen, setWasOpen] = useState(isOpen);
  /** Última chamada, para "Tentar de novo". */
  const lastCall = useRef<(() => Promise<GenerationResult<T>>) | null>(null);
  /** Sessão do painel: resposta de uma sessão já fechada é descartada. */
  const session = useRef(0);

  // Fechar por fora (a tela trocou `isOpen`) também zera o estado, como os botões do painel.
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (!isOpen) {
      setProposal(null);
      setFailure(null);
      setComment('');
      setPending(false);
    }
  }

  const close = () => {
    session.current += 1;
    lastCall.current = null;
    onClose();
  };

  const call = async (request: () => Promise<GenerationResult<T>>) => {
    const current = session.current;
    lastCall.current = request;
    setFailure(null);
    setPending(true);
    let result: GenerationResult<T>;
    try {
      result = await request();
    } catch {
      result = { ok: false, reason: 'failure', message: UNEXPECTED_FAILURE };
    }
    if (current !== session.current) return;
    setPending(false);
    if (result.ok) {
      setProposal(result);
      setComment('');
    } else {
      setFailure(result);
      // Seção ausente: a proposta anterior não vale mais para o perfil atual.
      if (result.reason === 'missing_sections') setProposal(null);
    }
  };

  const requestAdjust = () => {
    if (!proposal) return;
    const request: AdjustRequest<T> = {
      currentOutput: proposal.output,
      comment: comment.trim(),
      summary: proposal.summary,
    };
    void call(() => adjust(request));
  };

  const accept = () => {
    if (!proposal) return;
    onAccept(proposal.output);
    close();
  };

  const retry = () => {
    if (lastCall.current) void call(lastCall.current);
  };

  const footer = proposal ? (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="plain" onClick={close}>
        Descartar
      </Button>
      <Button type="button" variant="solid" disabled={pending} onClick={accept}>
        Aceitar
      </Button>
    </div>
  ) : undefined;

  return (
    <Drawer isOpen={isOpen} title={title} onClose={close} width={520} footer={footer}>
      <div className="flex flex-col gap-4">
        <div role="status" className="flex items-center gap-2">
          {pending && (
            <>
              <Spinner size={20} />
              <span>{proposal ? 'Ajustando a proposta…' : 'Gerando a proposta…'}</span>
            </>
          )}
        </div>

        {!proposal && !pending && (
          <div>
            <Button type="button" variant="solid" onClick={() => void call(generate)}>
              Gerar proposta
            </Button>
          </div>
        )}

        <ActionAlert error={failure?.reason === 'failure' ? failure.message : null} />
        {failure?.reason === 'failure' && (
          <div>
            <Button type="button" disabled={pending} onClick={retry}>
              Tentar de novo
            </Button>
          </div>
        )}

        {failure?.reason === 'missing_sections' && (
          <Alert type="warning" showIcon duration={0}>
            <p>O perfil do site não tem as seções que esta geração exige:</p>
            <ul className="mt-1 list-disc ps-5">
              {failure.missingSections.map((section) => (
                <li key={section}>
                  {profileHref ? (
                    <Link
                      href={`${profileHref}#secao-${section}`}
                      className="underline underline-offset-4"
                    >
                      {PROFILE_SECTION_LABEL[section]}
                    </Link>
                  ) : (
                    PROFILE_SECTION_LABEL[section]
                  )}
                </li>
              ))}
            </ul>
          </Alert>
        )}

        {proposal && (
          <section aria-label="Proposta" className="flex flex-col gap-2">
            <p className={SECTION_HINT_CLASS}>
              Receita {proposal.recipe.id}, versão {String(proposal.recipe.version)}
            </p>
            <div>{renderOutput(proposal.output)}</div>
          </section>
        )}

        {proposal && (
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              requestAdjust();
            }}
          >
            <label htmlFor={commentId} className="font-semibold">
              Comentário para ajustar
            </label>
            <Input
              textArea
              id={commentId}
              rows={3}
              maxLength={COMMENT_MAX_LENGTH}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
            />
            <div>
              <Button type="submit" disabled={pending || comment.trim() === ''}>
                Pedir ajuste
              </Button>
            </div>
          </form>
        )}
      </div>
    </Drawer>
  );
}
