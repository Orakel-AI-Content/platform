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
// seguinte, e tudo some ao aceitar, descartar ou fechar. Opcionais, para telas que escolhem
// do lote em vez de pôr a proposta num formulário (sugestões de pauta): campos do pedido antes
// de gerar (`inputs`), painel sem ajuste (sem `adjust`) e aceite que grava e pode ser recusado
// (`onAccept` devolve a promessa do resultado; recusado, o painel fica aberto com o motivo).

const UNEXPECTED_FAILURE = 'Não foi possível concluir o pedido. Tente de novo.';

type Proposal<T> = Extract<GenerationResult<T>, { ok: true }>;
type Failure<T> = Exclude<GenerationResult<T>, { ok: true }>;

/** Resultado de um aceite que grava: recusado, o painel continua aberto e mostra o motivo. */
export type AcceptResult = { ok: true } | { ok: false; message: string };

export type GenerationDrawerProps<T> = {
  isOpen: boolean;
  /** Título do painel, com o texto que ele gera ("Gerar descrição do autor"). */
  title: string;
  /** Pede a primeira proposta. */
  generate: () => Promise<GenerationResult<T>>;
  /**
   * Pede uma nova proposta a partir da atual, do comentário e do resumo anterior. Sem ele, o
   * painel não oferece ajuste.
   */
  adjust?: (request: AdjustRequest<T>) => Promise<GenerationResult<T>>;
  /**
   * Recebe a proposta aceita. Sem retorno, o painel fecha logo depois; devolvendo a promessa
   * de um `AcceptResult`, o painel espera, fecha se der certo e mostra o motivo se não der.
   */
  onAccept: (output: T) => void | Promise<AcceptResult>;
  /** Campos do pedido (quantidade, orientação), mostrados antes de gerar. */
  inputs?: ReactNode;
  /** Texto do botão que pede a proposta; padrão "Gerar proposta". */
  generateLabel?: string;
  /** Texto do botão de aceite; padrão "Aceitar". */
  acceptLabel?: string;
  /** Desliga o aceite (nada marcado no lote, por exemplo). */
  acceptDisabled?: boolean;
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
  inputs,
  generateLabel = 'Gerar proposta',
  acceptLabel = 'Aceitar',
  acceptDisabled = false,
}: GenerationDrawerProps<T>) {
  const commentId = useId();
  const [proposal, setProposal] = useState<Proposal<T> | null>(null);
  const [failure, setFailure] = useState<Failure<T> | null>(null);
  const [comment, setComment] = useState('');
  const [pending, setPending] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);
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
      setAccepting(false);
      setAcceptError(null);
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
    setAcceptError(null);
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
    if (!proposal || !adjust) return;
    const request: AdjustRequest<T> = {
      currentOutput: proposal.output,
      comment: comment.trim(),
      summary: proposal.summary,
    };
    void call(() => adjust(request));
  };

  const accept = async () => {
    if (!proposal) return;
    const current = session.current;
    const saving = onAccept(proposal.output);
    if (saving === undefined) {
      close();
      return;
    }
    setFailure(null);
    setAcceptError(null);
    setAccepting(true);
    let result: AcceptResult;
    try {
      result = await saving;
    } catch {
      result = { ok: false, message: UNEXPECTED_FAILURE };
    }
    if (current !== session.current) return;
    setAccepting(false);
    if (result.ok) close();
    else setAcceptError(result.message);
  };

  const retry = () => {
    if (lastCall.current) void call(lastCall.current);
  };

  const footer = proposal ? (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="plain" onClick={close}>
        Descartar
      </Button>
      <Button
        type="button"
        variant="solid"
        disabled={pending || accepting || acceptDisabled}
        loading={accepting}
        onClick={() => void accept()}
      >
        {acceptLabel}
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

        {!proposal && inputs}

        {!proposal && !pending && (
          <div>
            <Button type="button" variant="solid" onClick={() => void call(generate)}>
              {generateLabel}
            </Button>
          </div>
        )}

        {/* Uma região só: falha do pedido ou recusa do aceite (os dois nunca coexistem). */}
        <ActionAlert error={failure?.reason === 'failure' ? failure.message : acceptError} />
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

        {proposal && adjust && (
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
