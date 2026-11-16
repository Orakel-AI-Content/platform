// Ecme v1.3.10 (e5f9a1d): src/components/shared/ConfirmDialog.tsx
// Adaptado (#209):
// - `role="alertdialog"`, com o título ligado por `aria-labelledby` e o texto por
//   `aria-describedby`: a confirmação interrompe o fluxo, e o leitor de tela lê a pergunta;
// - cores do ícone pelos tokens do `@theme` (`info`, `success`, `warning`, `error` e os
//   `-subtle`), no lugar da paleta padrão do Tailwind (blue, emerald, amber e red), que o
//   Backoffice não usa; o ícone fica `aria-hidden`;
// - textos padrão em pt-BR ("Cancelar" e "Confirmar");
// - sem `onClose`, o Esc, o fundo e o botão Fechar chamam o `onCancel`.
// Acrescentado (#327): a cor de erro da ação destrutiva, a do botão "Delete" do `CustomerEdit`
// do Ecme (`dangerButtonClass`, no gatilho) e o "Confirmar" em `bg-error`
// (`dangerConfirmButtonProps`, com `type="danger"`). O Ecme deixa o gatilho transparente; aqui
// só no escuro, onde o fundo do `default` (gray-700) daria 3,67:1 com o `error`. No claro, fica
// o branco do `default`: transparente, numa linha de tabela em hover sobre o body (#eeeeee),
// o `error` daria 4,25:1.
// Acrescentado (#873): os gatilhos que avançam e que voltam, no mesmo formato, em `success`
// (`successButtonClass`) e `warning` (`warningButtonClass`): a cor do botão diz a função.
'use client';

import {
  HiCheckCircle,
  HiOutlineInformationCircle,
  HiOutlineExclamation,
  HiOutlineExclamationCircle,
} from 'react-icons/hi';
import Avatar from '@/components/ui/Avatar';
import Button from '@/components/ui/Button';
import Dialog from '@/components/ui/Dialog';
import useUniqueId from '@/components/ui/hooks/useUniqueId';
import type { ReactNode } from 'react';
import type { DialogProps } from '@/components/ui/Dialog';
import type { ButtonProps } from '@/components/ui/Button';

type StatusType = 'info' | 'success' | 'warning' | 'danger';

interface ConfirmDialogProps extends Omit<DialogProps, 'title'> {
  cancelText?: ReactNode | string;
  confirmText?: ReactNode | string;
  confirmButtonProps?: ButtonProps;
  cancelButtonProps?: ButtonProps;
  type?: StatusType;
  title?: ReactNode | string;
  onCancel?: () => void;
  onConfirm?: () => void;
}

// Gatilhos pela consequência (ADR 0026). O que remove ou aborta é vermelho sólido com texto
// branco: `error` no claro (4,94:1) e `error-deep` no escuro (o `error` do escuro dá 2,82:1); o
// hover não clareia o fundo, acende o halo. Os outros dois têm contorno de 1px na cor, texto na
// cor e, no hover, a borda inteira e um halo de 4px a 15%. No claro, o fundo fica branco: os tokens do claro
// chegam a 4,5:1 só sobre o branco, e qualquer tinta atrás do texto os derruba. No escuro, a
// tinta de 10% sobre o cartão (`gray-800`) mantém o AA (`error` 4,66:1, `success` 5,11:1,
// `warning` 5,87:1). Strings literais: o Tailwind só gera as classes que encontra inteiras.

/** `customColorClass` do botão que dispara a ação destrutiva (remover, despublicar, cancelar). */
export const dangerButtonClass = () =>
  'bg-error border-error text-neutral shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_1px_2px_rgb(0_0_0/0.12)] hover:bg-error hover:border-error hover:text-neutral hover:ring-4 hover:ring-error/20 dark:bg-error-deep dark:border-error-deep dark:text-neutral dark:hover:bg-error-deep dark:hover:border-error-deep dark:hover:text-neutral dark:hover:ring-error/25';

/**
 * `customColorClass` do gatilho que leva ao ar (publicar, atualizar, retomar, criar), no mesmo
 * formato do `dangerButtonClass`, em `success`.
 */
export const successButtonClass = () =>
  'bg-white border-success/50 text-success shadow-xs hover:bg-white hover:border-success hover:text-success hover:ring-4 hover:ring-success/15 dark:bg-success/10 dark:border-success/40 dark:text-success dark:shadow-none dark:hover:bg-success/10 dark:hover:border-success dark:hover:text-success';

/**
 * `customColorClass` do gatilho que volta ou interrompe (reverter, desfazer, pausar, reaplicar),
 * no mesmo formato do `dangerButtonClass`, em `warning`.
 */
export const warningButtonClass = () =>
  'bg-white border-warning/50 text-warning shadow-xs hover:bg-white hover:border-warning hover:text-warning hover:ring-4 hover:ring-warning/15 dark:bg-warning/10 dark:border-warning/40 dark:text-warning dark:shadow-none dark:hover:bg-warning/10 dark:hover:border-warning dark:hover:text-warning';

/**
 * "Confirmar" de um `ConfirmDialog type="danger"`: o `solid` em `bg-error`, com texto branco. No
 * escuro, o fundo é o `error-deep` (4,94:1 com branco; o `error` do escuro não chega a 4,5:1,
 * ADR 0026). O hover não mexe no fundo e troca o halo azul do `solid` pelo vermelho.
 */
export const dangerConfirmButtonProps: ButtonProps = {
  customColorClass: () =>
    'bg-error hover:bg-error dark:bg-error-deep dark:hover:bg-error-deep dark:hover:ring-error/25',
};

const STATUS: Record<StatusType, { className: string; icon: ReactNode }> = {
  info: { className: 'bg-info-subtle text-info', icon: <HiOutlineInformationCircle /> },
  success: { className: 'bg-success-subtle text-success', icon: <HiCheckCircle /> },
  warning: { className: 'bg-warning-subtle text-warning', icon: <HiOutlineExclamationCircle /> },
  danger: { className: 'bg-error-subtle text-error', icon: <HiOutlineExclamation /> },
};

const StatusIcon = ({ status }: { status: StatusType }) => {
  const { className, icon } = STATUS[status];
  return (
    <Avatar className={className} shape="circle">
      <span aria-hidden className="text-2xl">
        {icon}
      </span>
    </Avatar>
  );
};

const ConfirmDialog = (props: ConfirmDialogProps) => {
  const {
    aria,
    type = 'info',
    title,
    children,
    onCancel,
    onClose,
    onConfirm,
    cancelText = 'Cancelar',
    confirmText = 'Confirmar',
    confirmButtonProps,
    cancelButtonProps,
    role = 'alertdialog',
    ...rest
  } = props;

  const titleId = useUniqueId('confirm-title-');
  const bodyId = useUniqueId('confirm-body-');

  const handleCancel = () => {
    onCancel?.();
  };

  const handleConfirm = () => {
    onConfirm?.();
  };

  return (
    <Dialog
      contentClassName="pb-0 px-0"
      role={role}
      aria={{
        ...(title ? { labelledby: titleId } : {}),
        ...(children ? { describedby: bodyId } : {}),
        ...aria,
      }}
      onClose={onClose ?? handleCancel}
      {...rest}
    >
      <div className="px-6 pb-6 pt-2 flex">
        <div>
          <StatusIcon status={type} />
        </div>
        <div className="ml-4 rtl:mr-4">
          <h5 id={titleId} className="mb-2">
            {title}
          </h5>
          <div id={bodyId}>{children}</div>
        </div>
      </div>
      <div className="px-6 py-3 bg-gray-100 dark:bg-gray-700 rounded-bl-2xl rounded-br-2xl">
        <div className="flex justify-end items-center gap-2">
          <Button size="sm" onClick={handleCancel} {...cancelButtonProps}>
            {cancelText}
          </Button>
          <Button size="sm" variant="solid" onClick={handleConfirm} {...confirmButtonProps}>
            {confirmText}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};

export default ConfirmDialog;
