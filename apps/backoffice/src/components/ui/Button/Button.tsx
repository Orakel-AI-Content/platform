// Ecme v1.3.10 (e5f9a1d): src/components/ui/Button/Button.tsx
// Adaptado (#205), pela acessibilidade:
// - `disabled` chega ao elemento: atributo nativo num <button> (sai da ordem do Tab), e
//   `aria-disabled` em outro elemento (`asElement`); o Ecme o descartava;
// - `loading` anuncia o estado (`aria-busy` e `aria-disabled`) e continua bloqueando o clique,
//   sem tirar o foco do botão;
// - o `solid` mantém o texto branco no escuro e troca o fundo pelo `primary-deep` (4,83:1); o
//   `primary` do escuro dá 3,56:1 com branco (par em ECME_PAIRS do globals-contrast.test.ts). No
//   hover do escuro, o fundo fica e entra o halo dos gatilhos (ADR 0026): clarear o azul derruba
//   o contraste, e um filtro de brilho escureceria o texto junto;
// - `href` e `download` tipados (#247), para o link com cara de botão (`asElement={Link}` ou
//   `asElement="a"`), como o `href` do Dropdown.Item (#239); `target` e `rel` (#274), para o
//   link que abre em nova aba.
// - o hover do `plain` usa `hover:text-primary-deep` no claro: o `primary-mild` do Ecme dá 4,14:1
//   sobre `gray-100` (#396; par em ECME_PAIRS); o escuro mantém o `primary-mild`. Saem o
//   `dark:primary-mild` e o `dark:active:primary-mild` do Ecme, que não são utilities.
// - revisão dos botões (ADR 0026): o `default` deixa de ser um bloco `gray-700` no escuro (igual
//   aos campos) e vira contorno `gray-600` sem preenchimento; no hover, fundo e borda sobem um
//   degrau, sem o contorno azul do Ecme. O `solid` ganha o brilho de 1px no topo e a sombra curta.
'use client';

import classNames from '../utils/classNames';
import { useConfig } from '../ConfigProvider';
import { useForm } from '../Form/context';
import { useInputGroup } from '../InputGroup/context';
import { CONTROL_SIZES, SIZES } from '../utils/constants';
import { Spinner } from '../Spinner';
import type { CommonProps, TypeAttributes } from '../@types/common';
import type { ReactNode, ComponentPropsWithRef, MouseEvent, ElementType } from 'react';

export interface ButtonProps extends CommonProps, Omit<ComponentPropsWithRef<'button'>, 'onClick'> {
  asElement?: ElementType;
  /** Com `asElement` de link (`Link`, `"a"`): o destino. */
  href?: string;
  /** Com `asElement="a"`: baixa o destino com este nome (rota de download). */
  download?: string;
  /** Com `asElement="a"`: onde abrir o destino (`_blank`, com `rel="noopener noreferrer"`). */
  target?: string;
  rel?: string;
  active?: boolean;
  block?: boolean;
  clickFeedback?: boolean;
  customColorClass?: (state: { active: boolean; unclickable: boolean }) => string;
  disabled?: boolean;
  icon?: string | ReactNode;
  loading?: boolean;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: React.Ref<HTMLButtonElement>;
  shape?: TypeAttributes.Shape;
  size?: TypeAttributes.Size;
  variant?: 'solid' | 'plain' | 'default';
  iconAlignment?: 'start' | 'end';
}

type ButtonColor = {
  bgColor: string;
  hoverColor: string;
  activeColor: string;
  textColor: string;
};

const radiusShape: Record<TypeAttributes.Shape, string> = {
  round: 'rounded-xl',
  circle: 'rounded-full',
  none: 'rounded-none',
};

const Button = (props: ButtonProps) => {
  const {
    asElement: Component = 'button',
    active = false,
    block = false,
    children,
    className,
    clickFeedback = true,
    customColorClass,
    disabled,
    icon,
    loading = false,
    ref,
    shape = 'round',
    size,
    variant = 'default',
    iconAlignment = 'start',
    ...rest
  } = props;
  const { controlSize, ui } = useConfig();
  const formControlSize = useForm()?.size;
  const inputGroupSize = useInputGroup()?.size;
  const defaultClass = 'button';
  const sizeIconClass = 'inline-flex items-center justify-center';

  const buttonSize = size || inputGroupSize || formControlSize || controlSize;
  const feedback = !ui?.button?.disableClickFeedback || clickFeedback;
  const unclickable = disabled || loading;

  const getButtonSize = () => {
    let sizeClass: string;
    switch (buttonSize) {
      case SIZES.LG:
        sizeClass = classNames(
          CONTROL_SIZES.lg.h,
          radiusShape[shape],
          icon && !children
            ? `${CONTROL_SIZES.lg.w} ${sizeIconClass} text-2xl`
            : 'px-8 py-2 text-base',
        );
        break;
      case SIZES.SM:
        sizeClass = classNames(
          CONTROL_SIZES.sm.h,
          shape === 'round' ? 'rounded-xl' : radiusShape[shape],
          icon && !children
            ? `${CONTROL_SIZES.sm.w} ${sizeIconClass} text-lg`
            : 'px-3 py-2 text-sm',
        );
        break;
      case SIZES.XS:
        sizeClass = classNames(
          CONTROL_SIZES.xs.h,
          shape === 'round' ? 'rounded-lg' : radiusShape[shape],
          icon && !children
            ? `${CONTROL_SIZES.xs.w} ${sizeIconClass} text-base`
            : 'px-3 py-1 text-xs',
        );
        break;
      default:
        sizeClass = classNames(
          CONTROL_SIZES.md.h,
          radiusShape[shape],
          icon && !children ? `${CONTROL_SIZES.md.w} ${sizeIconClass} text-xl` : 'px-5 py-2',
        );
        break;
    }
    return sizeClass;
  };

  const disabledClass = 'opacity-50 cursor-not-allowed';

  const solidColor = () => {
    const btn = {
      bgColor: classNames(
        active ? `bg-primary-deep` : `bg-primary dark:bg-primary-deep`,
        'shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_1px_2px_rgb(0_0_0/0.12)]',
      ),
      textColor: 'text-neutral',
      hoverColor: active
        ? ''
        : `hover:bg-primary-mild dark:hover:bg-primary-deep dark:hover:ring-4 dark:hover:ring-primary/25`,
      activeColor: ``,
    };
    return getBtnColor(btn);
  };

  const plainColor = () => {
    const btn = {
      bgColor: ``,
      textColor: ``,
      hoverColor: active ? '' : `hover:text-primary-deep dark:hover:text-primary-mild`,
      activeColor: ``,
    };
    return getBtnColor(btn);
  };

  const defaultColor = () => {
    const btn = {
      bgColor: active
        ? `bg-gray-100 border border-gray-400 dark:bg-gray-700 dark:border-gray-500`
        : `bg-white border border-gray-300 shadow-xs dark:bg-transparent dark:border-gray-600 dark:shadow-none`,
      textColor: `text-gray-700 dark:text-gray-100`,
      hoverColor: active
        ? ''
        : `hover:bg-gray-50 hover:border-gray-400 hover:text-gray-900 dark:hover:bg-gray-700 dark:hover:border-gray-500 dark:hover:text-white`,
      activeColor: ``,
    };
    return getBtnColor(btn);
  };

  const getBtnColor = ({ bgColor, hoverColor, activeColor, textColor }: ButtonColor) => {
    return classNames(bgColor, unclickable ? disabledClass : [hoverColor, activeColor], textColor);
  };

  const btnColor = () => {
    switch (variant) {
      case 'solid':
        return solidColor();
      case 'plain':
        return plainColor();
      case 'default':
        return defaultColor();
      default:
        return defaultColor();
    }
  };

  const classes = classNames(
    defaultClass,
    btnColor(),
    getButtonSize(),
    className,
    block ? 'w-full' : '',
    feedback && !unclickable && 'button-press-feedback',
    customColorClass?.({
      active,
      unclickable,
    }),
  );

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    const { onClick } = props;
    if (unclickable) {
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };

  const renderChildren = () => {
    if (loading && children) {
      return (
        <span className="flex items-center justify-center">
          <Spinner enableTheme={false} className="mr-1" />
          {children}
        </span>
      );
    }

    if (icon && !children && loading) {
      return <Spinner enableTheme={false} />;
    }

    if (icon && !children && !loading) {
      return <>{icon}</>;
    }

    if (icon && children && !loading) {
      return (
        <span className="flex gap-1 items-center justify-center">
          {iconAlignment === 'start' && <span className="text-lg">{icon}</span>}
          <span>{children}</span>
          {iconAlignment === 'end' && <span className="text-lg">{icon}</span>}
        </span>
      );
    }

    return <>{children}</>;
  };

  return (
    <Component
      ref={ref}
      className={classes}
      {...rest}
      {...(Component === 'button' ? { disabled } : { 'aria-disabled': disabled || undefined })}
      {...(loading && {
        'aria-busy': true,
        'aria-disabled': true,
      })}
      onClick={handleClick}
    >
      {renderChildren()}
    </Component>
  );
};

export default Button;
