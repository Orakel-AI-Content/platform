import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { successButtonClass, warningButtonClass } from '../components/shared/ConfirmDialog.tsx';

// Contraste dos tokens do Backoffice (#85; paleta do Ecme desde #202), lidos do próprio
// globals.css nos dois temas. A razão é a da WCAG 2.x, como em packages/tokens/src/contrast.ts
// (que o pacote não exporta); a leitura de hex e OKLCH fica aqui para o Backoffice não depender
// do @orakel/tokens.

const css = readFileSync(new URL('globals.css', import.meta.url), 'utf8');

type Theme = Map<string, string>;

/** Variáveis `--nome: valor;` de um bloco de CSS. */
function variables(block: string): Theme {
  return new Map(
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]),
  );
}

function block(pattern: RegExp): string {
  const match = pattern.exec(css);
  if (!match) throw new Error(`Bloco não encontrado no globals.css: ${pattern}`);
  return match[1]!;
}

/** O tema escuro herda do claro o que não redefine. */
const light = variables(block(/^:root\s*\{([^}]*)\}/m));
const dark = new Map([...light, ...variables(block(/^\.dark\s*\{([^}]*)\}/m))]);
const THEMES = { claro: light, escuro: dark };

/** Valor final da variável no tema, seguindo `var(--outra)` (ex.: --ring → --primary). */
function resolve(theme: Theme, name: string, seen: readonly string[] = []): string | undefined {
  const value = theme.get(name);
  const reference = value === undefined ? undefined : /^var\(--([\w-]+)\)$/.exec(value);
  if (!reference) return value;
  if (seen.includes(name))
    throw new Error(`Referência circular: --${[...seen, name].join(' → --')}`);
  return resolve(theme, reference[1]!, [...seen, name]);
}

/** `oklch(L C h)` → sRGB codificado (0 a 1), cortado na gama. */
export function oklchToSrgb(value: string): [number, number, number] {
  const match = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  if (!match) throw new Error(`Cor fora do formato oklch(L C h): ${value}`);
  const [lightness, chroma, hue] = match.slice(1).map(Number) as [number, number, number];
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map((c) => {
    const clamped = Math.min(1, Math.max(0, c));
    return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  }) as [number, number, number];
}

/** `#rrggbb` ou `#rrggbbaa` → sRGB codificado (0 a 1). O alfa é ignorado: as cores com
 *  transparência (os `-subtle` do Ecme) são fundos tingidos, fora dos pares de texto. */
export function hexToSrgb(value: string): [number, number, number] {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})(?:[\da-f]{2})?$/i.exec(value);
  if (!match) throw new Error(`Cor fora do formato #rrggbb: ${value}`);
  return match.slice(1).map((pair) => parseInt(pair, 16) / 255) as [number, number, number];
}

function toSrgb(value: string): [number, number, number] {
  return value.startsWith('#') ? hexToSrgb(value) : oklchToSrgb(value);
}

function luminance(value: string): number {
  const [r, g, b] = toSrgb(value).map((c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Razão de contraste, de 1 a 21. A WCAG não arredonda: 4,49 não passa em 4,5. */
function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

type ThemeName = keyof typeof THEMES;

/**
 * [primeiro plano, fundo, mínimo] em cada tema: texto a 4,5:1 (1.4.3) e foco a 3:1 (1.4.11,
 * 2.4.13). O fundo da página é neutral no claro e gray-950 no escuro (o body do globals.css);
 * o fundo atenuado, gray-100 e gray-800; o texto secundário, gray-600 e gray-400.
 */
const PAIRS: Record<ThemeName, readonly (readonly [string, string, number])[]> = {
  claro: [
    // Texto e texto secundário sobre o fundo da página e o atenuado.
    ['gray-900', 'neutral', 4.5],
    ['gray-900', 'gray-100', 4.5],
    ['gray-600', 'neutral', 4.5],
    ['gray-600', 'gray-100', 4.5],
    // Texto sobre as cores do Ecme como fundo e no hover do botão.
    ['neutral', 'primary', 4.5],
    ['neutral', 'primary-mild', 4.5],
    ['neutral', 'error', 4.5],
    ['neutral', 'error-deep', 4.5],
    ['neutral', 'success', 4.5],
    ['neutral', 'info', 4.5],
    // Cores do Ecme como texto sobre o fundo da página.
    ['primary', 'neutral', 4.5],
    ['error', 'neutral', 4.5],
    ['warning', 'neutral', 4.5],
    ['success', 'neutral', 4.5],
    ['info', 'neutral', 4.5],
    // Foco.
    ['ring', 'neutral', 3],
    ['ring', 'gray-100', 3],
  ],
  escuro: [
    ['gray-100', 'gray-950', 4.5],
    ['gray-100', 'gray-800', 4.5],
    ['gray-400', 'gray-950', 4.5],
    ['gray-400', 'gray-800', 4.5],
    ['gray-950', 'primary', 4.5],
    ['gray-950', 'primary-mild', 4.5],
    ['gray-950', 'error', 4.5],
    ['neutral', 'error-deep', 4.5],
    ['gray-950', 'success', 4.5],
    ['gray-950', 'info', 4.5],
    ['primary', 'gray-950', 4.5],
    ['error', 'gray-950', 4.5],
    ['warning', 'gray-950', 4.5],
    ['success', 'gray-950', 4.5],
    ['info', 'gray-950', 4.5],
    // A escala gray não muda de tema: os pares claros dela valem também aqui.
    ['gray-900', 'gray-100', 4.5],
    ['gray-600', 'gray-100', 4.5],
    ['ring', 'gray-950', 3],
    ['ring', 'gray-800', 3],
  ],
};

/**
 * Pares do Ecme (#217) como o tema os combina: no Ecme o tema escuro não troca tokens, troca o
 * degrau da escala pelas variantes `dark:`. As classes são as do template (body do
 * `tailwind/index.css`, `_card.css` e `_input.css` do design-reference), ou a substituta que o
 * port usa quando a do Ecme não chega ao mínimo (`ecme`, a original, e docs/migration/ecme.md).
 * Par novo com `dark:` num componente portado entra aqui.
 */
type EcmePair = {
  name: string;
  theme: ThemeName;
  text: string;
  background: string;
  minimum: number;
  ecme?: string;
  /** Fundo original do Ecme, quando a substituição é no fundo (#206, Avatar). */
  ecmeBackground?: string;
};

const ECME_PAIRS: readonly EcmePair[] = [
  // Claro.
  {
    name: 'texto do body',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
    ecme: 'text-gray-500',
  },
  {
    name: 'título no body',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    // O cartão não define cor de texto: herda a do body, já substituída.
    name: 'texto no cartão',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'título no cartão',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'texto do campo',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'placeholder do campo',
    theme: 'claro',
    text: 'placeholder:text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
    ecme: 'placeholder:text-gray-400',
  },
  {
    name: 'link no body',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'link no cartão',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'foco no body',
    theme: 'claro',
    text: 'outline-ring',
    background: 'bg-gray-100',
    minimum: 3,
  },
  {
    name: 'foco no cartão',
    theme: 'claro',
    text: 'outline-ring',
    background: 'bg-white',
    minimum: 3,
  },
  // Escuro.
  {
    name: 'texto do body',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'título no body',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'texto no cartão',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'título no cartão',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'texto do campo',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
  },
  {
    name: 'placeholder do campo',
    theme: 'escuro',
    text: 'dark:placeholder:text-gray-300',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
    ecme: 'placeholder:text-gray-400',
  },
  {
    name: 'link no body',
    theme: 'escuro',
    text: 'dark:text-primary',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'link no cartão',
    theme: 'escuro',
    text: 'dark:text-primary-mild',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
    ecme: 'text-primary',
  },
  {
    name: 'foco no body',
    theme: 'escuro',
    text: 'outline-ring',
    background: 'dark:bg-gray-950',
    minimum: 3,
  },
  {
    name: 'foco no cartão',
    theme: 'escuro',
    text: 'outline-ring',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  // Button (#205): solid (normal e hover) e default.
  {
    name: 'botão solid',
    theme: 'claro',
    text: 'text-neutral',
    background: 'bg-primary',
    minimum: 4.5,
  },
  {
    name: 'botão solid no hover',
    theme: 'claro',
    text: 'text-neutral',
    background: 'hover:bg-primary-mild',
    minimum: 4.5,
  },
  {
    name: 'confirmar remoção',
    theme: 'claro',
    text: 'text-neutral',
    background: 'bg-error',
    minimum: 4.5,
  },
  {
    // Gatilho de remoção (`dangerButtonClass`, ADR 0026): sólido como o "Confirmar".
    name: 'gatilho de remoção',
    theme: 'claro',
    text: 'text-neutral',
    background: 'hover:bg-error',
    minimum: 4.5,
  },
  {
    name: 'botão default',
    theme: 'claro',
    text: 'text-gray-700',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    // Texto branco (ADR 0026): o fundo vira o `primary-deep`; o `primary` do Ecme não chega.
    name: 'botão solid',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-primary-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-primary',
  },
  {
    // O hover mantém o fundo e ganha o halo; o `primary-mild` do Ecme não chega com branco.
    name: 'botão solid no hover',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:hover:bg-primary-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:hover:bg-primary-mild',
  },
  {
    // "Confirmar" da remoção (`dangerConfirmButtonProps`): branco sobre o `error-deep`.
    name: 'confirmar remoção',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-error-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-error',
  },
  {
    name: 'gatilho de remoção',
    theme: 'escuro',
    text: 'dark:text-neutral',
    background: 'dark:hover:bg-error-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-error',
  },
  {
    // Sem preenchimento (ADR 0026): o fundo é o do cartão, o mais claro em que ele aparece.
    name: 'botão default',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  // Badge, Tag e Avatar (#206).
  {
    name: 'badge',
    theme: 'claro',
    text: 'text-neutral',
    background: 'bg-error',
    minimum: 4.5,
  },
  {
    // O selo da fila no item Revisão da barra lateral (#583): o Badge em `bg-primary`.
    name: 'selo da barra lateral',
    theme: 'claro',
    text: 'text-neutral',
    background: 'bg-primary',
    minimum: 4.5,
  },
  {
    name: 'tag',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'iniciais do avatar',
    theme: 'claro',
    text: 'text-gray-100',
    background: 'bg-gray-600',
    minimum: 4.5,
    ecmeBackground: 'bg-gray-400',
  },
  {
    name: 'badge',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-error-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-error',
  },
  {
    name: 'selo da barra lateral',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-primary-deep',
    minimum: 4.5,
  },
  {
    name: 'tag',
    theme: 'escuro',
    text: 'dark:text-gray-50',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
  },
  {
    name: 'iniciais do avatar',
    theme: 'escuro',
    text: 'text-gray-100',
    background: 'dark:bg-gray-600',
    minimum: 4.5,
  },
  // Form e InputGroup (#207): mensagem de erro e asterisco do FormItem (`_form.css`) e o texto
  // do complemento do InputGroup (`Addon.tsx`).
  {
    name: 'mensagem de erro no body',
    theme: 'claro',
    text: 'text-error',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'mensagem de erro no cartão',
    theme: 'claro',
    text: 'text-error',
    background: 'bg-white',
    minimum: 4.5,
  },
  // Fila de envio da mídia (#281): envio pronto em `success` no body (o recusado usa a mensagem
  // de erro no body, acima).
  {
    name: 'envio pronto na fila',
    theme: 'claro',
    text: 'text-success',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  // SchemaForm (#245): aviso de campo sem editor, dentro da seção em Card.
  {
    name: 'aviso no cartão',
    theme: 'claro',
    text: 'text-warning',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'complemento do campo',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-200',
    minimum: 4.5,
  },
  // Prefixo e sufixo do Input (#436): `.input-suffix-start` e `.input-suffix-end` de `input.css`,
  // sobre o fundo do campo.
  {
    name: 'prefixo e sufixo do campo',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'mensagem de erro no body',
    theme: 'escuro',
    text: 'dark:text-error',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'mensagem de erro no cartão',
    theme: 'escuro',
    text: 'dark:text-error',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'envio pronto na fila',
    theme: 'escuro',
    text: 'dark:text-success',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'aviso no cartão',
    theme: 'escuro',
    text: 'dark:text-warning',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    // O Ecme herdava a cor do texto do body.
    name: 'complemento do campo',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-600',
    minimum: 4.5,
    ecme: 'dark:text-gray-400',
  },
  {
    // O Ecme herdava a cor do texto do body.
    name: 'prefixo e sufixo do campo',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
    ecme: 'dark:text-gray-400',
  },
  // Select (#208): opções do menu (`_select.css`, `Option.tsx`) e o valor múltiplo. A opção
  // escolhida tem fundo `primary-subtle` (10% de primary sobre o menu); o par é contra o menu, e
  // a substituta tem folga para o tingido (6,0:1 no claro e 5,4:1 no escuro, compostos).
  {
    name: 'opção do menu',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'opção em foco',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'opção escolhida',
    theme: 'claro',
    text: 'text-primary-deep',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'valor múltiplo',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'bg-gray-50',
    minimum: 4.5,
  },
  // Valor múltiplo em foco pelas setas (#319): borda e anel primary sobre o fundo do valor e,
  // por fora, sobre o cartão (o controle em foco fica `bg-transparent`).
  {
    name: 'foco no valor múltiplo',
    theme: 'claro',
    text: 'ring-primary',
    background: 'bg-gray-50',
    minimum: 3,
  },
  {
    name: 'foco no valor múltiplo, sobre o cartão',
    theme: 'claro',
    text: 'ring-primary',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'opção do menu',
    theme: 'escuro',
    text: 'dark:text-gray-300',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'opção em foco',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'opção escolhida',
    theme: 'escuro',
    text: 'dark:text-primary-mild',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'valor múltiplo',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'foco no valor múltiplo',
    theme: 'escuro',
    text: 'ring-primary',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  {
    name: 'foco no valor múltiplo, sobre o cartão',
    theme: 'escuro',
    text: 'ring-primary',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  // Dropdown (#210): item do menu (`_menu-item.css`) sobre o `dropdown-menu` (`_dropdown.css`).
  {
    name: 'item do menu',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'item do menu no hover',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'item ativo do menu',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'item do menu',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'item do menu no hover',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
  },
  {
    name: 'item ativo do menu',
    theme: 'escuro',
    text: 'dark:text-primary',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  // Tooltip (#211): texto branco sobre a dica (`_tooltip.css`, `Tooltip.tsx`).
  {
    name: 'texto da dica',
    theme: 'claro',
    text: 'text-white',
    background: 'bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'texto da dica',
    theme: 'escuro',
    text: 'text-white',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  // Alert e Notification (#212). O fundo do alerta é o `-subtle` do tipo (10 a 27% da cor sobre
  // a página, alfa que este teste ignora): o par é contra a página, com folga para o tingido. A
  // descrição da notificação (`.notification-description`, #455) tinha a cor herdada do body.
  {
    name: 'texto do alerta',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'título da notificação',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'descrição da notificação',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'texto do alerta',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'título da notificação',
    theme: 'escuro',
    text: 'dark:text-white',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
  },
  {
    name: 'descrição da notificação',
    theme: 'escuro',
    text: 'dark:text-gray-300',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
    ecme: 'dark:text-gray-400',
  },
  // Table e Tabs (#213): cabeçalho da tabela, aba e aba ativa (sublinhado e pílula). O
  // cabeçalho no claro é medido sobre o body, o fundo mais escuro em que aparece; o resto, sobre
  // o cartão, onde as telas os põem.
  {
    name: 'cabeçalho da tabela',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
    ecme: 'text-gray-500',
  },
  {
    name: 'aba',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'aba ativa',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'aba ativa em pílula',
    theme: 'claro',
    text: 'text-neutral',
    background: 'bg-primary',
    minimum: 4.5,
  },
  {
    name: 'cabeçalho da tabela',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'aba',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'aba ativa',
    theme: 'escuro',
    text: 'dark:text-primary-mild',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
    ecme: 'text-primary',
  },
  {
    name: 'aba ativa em pílula',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-primary-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-primary',
  },
  // Pagination (#214): página, página no hover, página atual e total. A página e o total no
  // claro são medidos sobre o body, o fundo mais escuro em que aparecem; no escuro, sobre o
  // cartão.
  {
    name: 'página da paginação',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
    ecme: 'text-gray-500',
  },
  {
    name: 'página da paginação no hover',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'hover:bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'página atual da paginação',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'total da paginação',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
    ecme: 'text-gray-500',
  },
  {
    name: 'página da paginação',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'página da paginação no hover',
    theme: 'escuro',
    text: 'dark:hover:text-gray-100',
    background: 'dark:hover:bg-gray-600',
    minimum: 4.5,
  },
  {
    name: 'página atual da paginação',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-primary-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-primary',
  },
  {
    name: 'total da paginação',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  // Menu (#235): item, item ativo (`_menu-item.css`) e rótulo do grupo (`_menu.css`) sobre a
  // barra lateral (`side-nav-bg` do Ecme: branco no claro, gray-800 no escuro). O rótulo sem
  // variante herda o texto do body; no escuro, o item ativo usa a substituta do `menu.css`.
  {
    name: 'item do menu na barra',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'item ativo do menu na barra',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'rótulo do grupo do menu',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'item do menu na barra',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'item ativo do menu na barra',
    theme: 'escuro',
    text: 'dark:text-primary-mild',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
    ecme: 'dark:text-primary',
  },
  {
    name: 'rótulo do grupo do menu',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  // Trilha de navegação (#243): o Ecme não tem breadcrumb. Os links usam a cor do `.heading-text`,
  // e o item atual e o separador usam a do texto do body, sobre o fundo do body do Ecme.
  {
    name: 'link da trilha',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'link da trilha no hover',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'item atual da trilha',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'separador da trilha',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'link da trilha',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'link da trilha no hover',
    theme: 'escuro',
    text: 'dark:text-primary',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'item atual da trilha',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'separador da trilha',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  // Moldura (#237): a marca na barra lateral (`side-nav-bg`) e o e-mail, os papéis e o "Sair" no
  // header (`.header`), os dois brancos no claro e gray-800 no escuro.
  {
    name: 'marca na barra',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'e-mail e papéis no header',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: '"Sair" no header',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'marca na barra',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'e-mail e papéis no header',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: '"Sair" no header',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  // Toggle da barra lateral (#238): o ícone (componente de interface, 3:1) sobre o header.
  {
    name: 'ícone do toggle da barra no header',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'ícone do toggle da barra no header',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  // Menu de perfil (#239): o cabeçalho do menu (e-mail e papéis) sobre o `dropdown-menu`.
  {
    name: 'e-mail no menu de perfil',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'papéis no menu de perfil',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'e-mail no menu de perfil',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'papéis no menu de perfil',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  // Seletor de site (#241): o nome ou as iniciais do site no gatilho, sobre a barra lateral
  // (`side-nav-bg`) e no hover. O site atual no menu é o "item ativo do menu".
  {
    name: 'seletor de site na barra',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'seletor de site no hover',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'seletor de site na barra',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'seletor de site no hover',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
  },
  // PageHeader e EmptyState (#247), sobre o body: o título da tela (`.heading-text`), a
  // mensagem do estado vazio e o botão `default` das ações no hover, que no escuro fica
  // transparente (`dark:hover:bg-transparent`) e mostra o body.
  {
    name: 'título da tela',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'mensagem do estado vazio',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
    ecme: 'text-gray-500',
  },
  {
    name: 'botão default no hover',
    theme: 'claro',
    text: 'hover:text-gray-900',
    background: 'hover:bg-gray-50',
    minimum: 4.5,
  },
  {
    name: 'título da tela',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'mensagem do estado vazio',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'botão default no hover',
    theme: 'escuro',
    text: 'dark:hover:text-white',
    background: 'dark:hover:bg-gray-700',
    minimum: 4.5,
  }, // Texto rico e popover de link (#275): o conteúdo e a barra sobre o fundo do editor (o
  // contêiner do `shared/RichTextEditor`, gray-100 e gray-700), e o campo de link sobre a
  // superfície do Dropdown (white e gray-900). Os ícones são gráficos (3:1, WCAG 1.4.11). O
  // `dark:prose-p:text-gray-400` do Ecme cede ao texto do campo; o `text-primary` do botão
  // ativo, ao `primary-mild`.
  {
    name: 'texto do editor',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'intertítulo do editor',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'ícone da barra do editor',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-100',
    minimum: 3,
  },
  {
    name: 'ícone da barra do editor no hover',
    theme: 'claro',
    text: 'hover:text-primary-mild',
    background: 'bg-gray-100',
    minimum: 3,
  },
  {
    name: 'ícone ativo da barra do editor',
    theme: 'claro',
    text: 'aria-pressed:text-primary',
    background: 'bg-gray-100',
    minimum: 3,
  },
  {
    name: 'rótulo e dica do campo de link',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'erro do campo de link',
    theme: 'claro',
    text: 'text-error',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'texto do editor',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
    ecme: 'dark:text-gray-400',
  },
  {
    name: 'intertítulo do editor',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
  },
  {
    name: 'ícone da barra do editor',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-700',
    minimum: 3,
  },
  {
    name: 'ícone da barra do editor no hover',
    theme: 'escuro',
    text: 'dark:hover:text-primary-mild',
    background: 'dark:bg-gray-700',
    minimum: 3,
  },
  {
    name: 'ícone ativo da barra do editor',
    theme: 'escuro',
    text: 'dark:aria-pressed:text-primary-mild',
    background: 'dark:bg-gray-700',
    minimum: 3,
    ecme: 'text-primary',
  },
  {
    name: 'rótulo e dica do campo de link',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'erro do campo de link',
    theme: 'escuro',
    text: 'dark:text-error',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  }, // Switcher e Segment (#315): texto de `checkedContent`/`unCheckedContent` sobre o trilho, item
  // do Segment (normal, hover e ativo) e o foco dele sobre o trilho do Segment, que fica entre o
  // item e o fundo da tela.
  {
    name: 'texto do switcher desligado',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-200',
    minimum: 4.5,
    ecme: 'text-white',
  },
  {
    name: 'texto do switcher ligado',
    theme: 'claro',
    text: 'text-white',
    background: 'bg-primary',
    minimum: 4.5,
  },
  {
    name: 'item do segmento',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
    ecme: 'text-gray-500',
  },
  {
    name: 'item do segmento no hover',
    theme: 'claro',
    text: 'hover:text-gray-800',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'item ativo do segmento',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'foco no segmento',
    theme: 'claro',
    text: 'outline-ring',
    background: 'bg-gray-100',
    minimum: 3,
  },
  {
    name: 'texto do switcher desligado',
    theme: 'escuro',
    text: 'dark:text-white',
    background: 'dark:bg-gray-600',
    minimum: 4.5,
  },
  {
    name: 'texto do switcher ligado',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-primary-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-primary',
  },
  {
    name: 'item do segmento',
    theme: 'escuro',
    text: 'dark:text-gray-200',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
    ecme: 'dark:text-gray-400',
  },
  {
    name: 'item do segmento no hover',
    theme: 'escuro',
    text: 'hover:dark:text-gray-100',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
  },
  {
    name: 'item ativo do segmento',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'foco no segmento',
    theme: 'escuro',
    text: 'dark:outline-primary-mild',
    background: 'dark:bg-gray-700',
    minimum: 3,
    ecme: 'outline-ring',
  },
  // TimeInput (#316): o foco de cada campo (hora, minuto…) fica sobre o fundo do Input, que não
  // some no `focus-within` como some no `focus` do campo simples. O texto e o placeholder (`--`)
  // são os do campo, já nos pares "texto do campo" e "placeholder do campo".
  {
    name: 'foco no campo de horário',
    theme: 'claro',
    text: 'outline-ring',
    background: 'bg-gray-100',
    minimum: 3,
  },
  {
    name: 'foco no campo de horário',
    theme: 'escuro',
    text: 'dark:outline-primary-mild',
    background: 'dark:bg-gray-700',
    minimum: 3,
    ecme: 'outline-ring',
  },
  // Upload (#320): nome e tamanho do arquivo e o foco do botão de remover sobre o item da lista
  // (bg-gray-100 e dark:bg-gray-700). O foco da área de soltar fica sobre o body ou o cartão, já
  // nos pares "foco no body" e "foco no cartão".
  {
    name: 'nome do arquivo no Upload',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'nome do arquivo no Upload',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
  },
  {
    name: 'tamanho do arquivo no Upload',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
    ecme: 'text-gray-500',
  },
  {
    name: 'tamanho do arquivo no Upload',
    theme: 'escuro',
    text: 'dark:text-gray-300',
    background: 'dark:bg-gray-700',
    minimum: 4.5,
    ecme: 'dark:text-gray-400',
  },
  {
    name: 'foco no remover arquivo do Upload',
    theme: 'claro',
    text: 'outline-ring',
    background: 'bg-gray-100',
    minimum: 3,
  },
  {
    name: 'foco no remover arquivo do Upload',
    theme: 'escuro',
    text: 'dark:outline-primary-mild',
    background: 'dark:bg-gray-700',
    minimum: 3,
    ecme: 'outline-ring',
  },
  // Calendar (#317), sobre o cartão (bg-white e dark:bg-gray-800, o fundo mais claro em que ele
  // aparece no escuro; o painel do DateTimepicker, dark:bg-gray-900, dá mais contraste). Os dias
  // da semana herdam o texto do cartão; o foco é o do cartão; desabilitado (opacity-30) fica
  // fora, como na WCAG.
  {
    name: 'dia do mês',
    theme: 'claro',
    text: 'text-gray-700',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'dia de outro mês',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
    ecme: 'text-gray-400',
  },
  {
    name: 'dia no hover',
    theme: 'claro',
    text: 'text-gray-700',
    background: 'hover:bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'dia de outro mês no hover',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'hover:bg-gray-100',
    minimum: 4.5,
    ecme: 'text-gray-400',
  },
  {
    name: 'dia selecionado',
    theme: 'claro',
    text: 'text-neutral',
    background: 'bg-primary',
    minimum: 4.5,
  },
  {
    name: 'marca de hoje',
    theme: 'claro',
    text: 'ring-primary',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'mês e ano do cabeçalho',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'mês e ano do cabeçalho no hover',
    theme: 'claro',
    text: 'hover:text-primary',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'mês ou ano na grade',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'mês ou ano na grade no hover',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'hover:bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'mês ou ano ativo',
    theme: 'claro',
    text: 'text-neutral',
    background: 'bg-primary',
    minimum: 4.5,
  },
  {
    name: 'dia do mês',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'dia de outro mês',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
    ecme: 'dark:text-gray-600',
  },
  {
    name: 'dia no hover',
    theme: 'escuro',
    text: 'dark:hover:text-gray-300',
    background: 'dark:hover:bg-gray-600',
    minimum: 4.5,
  },
  {
    name: 'dia de outro mês no hover',
    theme: 'escuro',
    text: 'dark:hover:text-gray-300',
    background: 'dark:hover:bg-gray-600',
    minimum: 4.5,
  },
  {
    name: 'dia selecionado',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-primary-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-primary',
  },
  {
    name: 'marca de hoje',
    theme: 'escuro',
    text: 'ring-primary',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  {
    name: 'mês e ano do cabeçalho',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'mês e ano do cabeçalho no hover',
    theme: 'escuro',
    text: 'dark:hover:text-primary-mild',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
    ecme: 'hover:text-primary',
  },
  {
    name: 'mês ou ano na grade',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'mês ou ano na grade no hover',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:hover:bg-gray-600',
    minimum: 4.5,
    ecmeBackground: 'hover:bg-gray-100',
  },
  {
    name: 'mês ou ano ativo',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-primary-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-primary',
  },
  // DateTimepicker (#318): o Calendar e o foco sobre o painel (`.picker-panel`: bg-white no
  // claro, como o cartão, e dark:bg-gray-900 no escuro). O TimeInput, o Button e o botão de
  // limpar ficam sobre os próprios fundos, já nos pares deles.
  {
    name: 'dia do mês no painel do DateTimepicker',
    theme: 'claro',
    text: 'text-gray-700',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'dia de outro mês no painel do DateTimepicker',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'marca de hoje no painel do DateTimepicker',
    theme: 'claro',
    text: 'ring-primary',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'mês e ano do cabeçalho no painel do DateTimepicker',
    theme: 'claro',
    text: 'text-gray-900',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'mês e ano do cabeçalho no hover no painel do DateTimepicker',
    theme: 'claro',
    text: 'hover:text-primary',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'mês ou ano na grade no painel do DateTimepicker',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'foco no painel do DateTimepicker',
    theme: 'claro',
    text: 'outline-ring',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'dia do mês no painel do DateTimepicker',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'dia de outro mês no painel do DateTimepicker',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'marca de hoje no painel do DateTimepicker',
    theme: 'escuro',
    text: 'ring-primary',
    background: 'dark:bg-gray-900',
    minimum: 3,
  },
  {
    name: 'mês e ano do cabeçalho no painel do DateTimepicker',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'mês e ano do cabeçalho no hover no painel do DateTimepicker',
    theme: 'escuro',
    text: 'dark:hover:text-primary-mild',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'mês ou ano na grade no painel do DateTimepicker',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'foco no painel do DateTimepicker',
    theme: 'escuro',
    text: 'outline-ring',
    background: 'dark:bg-gray-900',
    minimum: 3,
  }, // EllipsisButton e BottomStickyBar (#322): o ícone do `plain` herda o texto do body e ganha o
  // `primary-mild` no hover; na barra de ações, sobre o fundo do cartão, com o foco do cartão.
  {
    name: 'ícone do EllipsisButton',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 3,
  },
  {
    name: 'ícone do EllipsisButton no hover',
    theme: 'claro',
    text: 'hover:text-primary-mild',
    background: 'bg-gray-100',
    minimum: 3,
  },
  {
    name: 'ícone do EllipsisButton na barra de ações',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'ícone do EllipsisButton na barra de ações no hover',
    theme: 'claro',
    text: 'hover:text-primary-mild',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'foco na barra de ações',
    theme: 'claro',
    text: 'outline-ring',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'ícone do EllipsisButton',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-950',
    minimum: 3,
  },
  {
    name: 'ícone do EllipsisButton no hover',
    theme: 'escuro',
    text: 'dark:hover:text-primary-mild',
    background: 'dark:bg-gray-950',
    minimum: 3,
  },
  {
    name: 'ícone do EllipsisButton na barra de ações',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  {
    name: 'ícone do EllipsisButton na barra de ações no hover',
    theme: 'escuro',
    text: 'dark:hover:text-primary-mild',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  {
    name: 'foco na barra de ações',
    theme: 'escuro',
    text: 'outline-ring',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  // Steps (#321): título da etapa (normal, com erro e no hover da clicável) e o número da atual,
  // no body e no cartão, e o ✓ da concluída sobre o primary. O número da pendente e o percentual
  // do Progress herdam a cor de título, já nos pares "título no body" e "título no cartão"; o
  // foco da etapa clicável é o da regra global, em "foco no body" e "foco no cartão".
  {
    name: 'título da etapa no body',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'título da etapa no cartão',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'título da etapa com erro no body',
    theme: 'claro',
    text: 'text-error',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'título da etapa com erro no cartão',
    theme: 'claro',
    text: 'text-error',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'título da etapa clicável no hover no body',
    theme: 'claro',
    text: 'hover:text-primary',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'título da etapa clicável no hover no cartão',
    theme: 'claro',
    text: 'hover:text-primary',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'ícone da etapa concluída',
    theme: 'claro',
    text: 'text-white',
    background: 'bg-primary',
    minimum: 4.5,
  },
  {
    name: 'número da etapa atual no body',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'número da etapa atual no cartão',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'título da etapa no body',
    theme: 'escuro',
    text: 'dark:text-gray-300',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'título da etapa no cartão',
    theme: 'escuro',
    text: 'dark:text-gray-300',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'título da etapa com erro no body',
    theme: 'escuro',
    text: 'dark:text-error',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'título da etapa com erro no cartão',
    theme: 'escuro',
    text: 'dark:text-error',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'título da etapa clicável no hover no body',
    theme: 'escuro',
    text: 'dark:hover:text-primary-mild',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'título da etapa clicável no hover no cartão',
    theme: 'escuro',
    text: 'dark:hover:text-primary-mild',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
    ecme: 'text-primary',
  },
  {
    name: 'ícone da etapa concluída',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-primary-deep',
    minimum: 4.5,
    ecmeBackground: 'dark:bg-primary',
  },
  {
    name: 'número da etapa atual no body',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'número da etapa atual no cartão',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  // Ação destrutiva (#327): o gatilho em `text-error`, branco no claro (como o cartão, em
  // "mensagem de erro") e transparente no escuro, sobre o body e o cartão (idem) e o popover do
  // link (gray-900). O "Confirmar" em `bg-error` é o texto do `solid` sobre o `error`.
  {
    name: 'ação destrutiva no popover',
    theme: 'claro',
    text: 'text-error',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'confirmar destrutivo',
    theme: 'claro',
    text: 'text-neutral',
    background: 'bg-error',
    minimum: 4.5,
  },
  {
    name: 'ação destrutiva no popover',
    theme: 'escuro',
    text: 'dark:text-error',
    background: 'dark:bg-gray-900',
    minimum: 4.5,
  },
  {
    name: 'confirmar destrutivo',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-error-deep',
    minimum: 4.5,
  },
  // Gatilhos que avançam e que voltam (#873): `text-success` e `text-warning`, no formato do
  // destrutivo, sobre o branco do `default` no claro e transparentes sobre o cartão no escuro.
  ...(['success', 'warning'] as const).flatMap((color): EcmePair[] => [
    {
      name: `gatilho ${color} no cartão`,
      theme: 'claro',
      text: `text-${color}`,
      background: 'bg-white',
      minimum: 4.5,
    },
    {
      name: `gatilho ${color} no cartão`,
      theme: 'escuro',
      text: `dark:text-${color}`,
      background: 'dark:bg-gray-800',
      minimum: 4.5,
    },
  ]),
  // Envio de imagens (#376): o texto da área do Upload arrastável no diálogo, sobre o
  // `bg-gray-100` da área no claro e o `dark:bg-gray-800` do diálogo no escuro (a área é
  // `dark:bg-transparent`). O azul fixo do Ecme, fora da paleta, vira `primary`; a segunda
  // linha troca o `opacity-60` do Ecme pela cor própria. O foco da área fica sobre o diálogo, já
  // nos pares "foco no cartão".
  {
    name: 'texto da área de envio',
    theme: 'claro',
    text: 'text-gray-800',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'escolher na área de envio',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'formatos na área de envio',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'texto da área de envio',
    theme: 'escuro',
    text: 'dark:text-white',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'escolher na área de envio',
    theme: 'escuro',
    text: 'dark:text-primary-mild',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
    ecme: 'text-primary',
  },
  {
    name: 'formatos na área de envio',
    theme: 'escuro',
    text: 'dark:text-gray-300',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  // Hover do botão `plain` (#396), o "Voltar" do editor e o da versão do conteúdo, no body e no
  // cartão. O `hover:text-primary-mild` do Ecme dá 4,14:1 sobre `gray-100`
  // no claro: o Button usa o `primary-deep` no claro e mantém o `primary-mild` no escuro.
  {
    name: 'hover do botão plain no body',
    theme: 'claro',
    text: 'hover:text-primary-deep',
    background: 'bg-gray-100',
    minimum: 4.5,
    ecme: 'hover:text-primary-mild',
  },
  {
    name: 'hover do botão plain no cartão',
    theme: 'claro',
    text: 'hover:text-primary-deep',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'hover do botão plain no body',
    theme: 'escuro',
    text: 'dark:hover:text-primary-mild',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'hover do botão plain no cartão',
    theme: 'escuro',
    text: 'dark:hover:text-primary-mild',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  // Fila de envio da mídia no cartão da biblioteca (#396): o envio pronto em `success` (o
  // recusado já está em "mensagem de erro no cartão"); e o aviso do SchemaForm fora do Card.
  {
    name: 'envio pronto na fila, no cartão',
    theme: 'claro',
    text: 'text-success',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'aviso no body',
    theme: 'claro',
    text: 'text-warning',
    background: 'bg-gray-100',
    minimum: 4.5,
  },
  {
    name: 'envio pronto na fila, no cartão',
    theme: 'escuro',
    text: 'dark:text-success',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'aviso no body',
    theme: 'escuro',
    text: 'dark:text-warning',
    background: 'dark:bg-gray-950',
    minimum: 4.5,
  },
  // NavigationIndicator (#396): o aviso de navegação em `bg-primary`, com o texto do `solid`.
  {
    name: 'indicador de navegação',
    theme: 'claro',
    text: 'text-neutral',
    background: 'bg-primary',
    minimum: 4.5,
  },
  {
    name: 'indicador de navegação',
    theme: 'escuro',
    text: 'text-neutral',
    background: 'dark:bg-primary-deep',
    minimum: 4.5,
  },
  // Skip link do (admin)/layout.tsx (#396): visível só com foco, com o texto do body sobre o
  // fundo próprio e o contorno de foco sobre o mesmo fundo (o da página).
  {
    name: 'skip link com foco',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'focus:bg-neutral',
    minimum: 4.5,
  },
  {
    name: 'foco no skip link',
    theme: 'claro',
    text: 'outline-ring',
    background: 'focus:bg-neutral',
    minimum: 3,
  },
  {
    name: 'skip link com foco',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:focus:bg-gray-950',
    minimum: 4.5,
  },
  {
    name: 'foco no skip link',
    theme: 'escuro',
    text: 'outline-ring',
    background: 'dark:focus:bg-gray-950',
    minimum: 3,
  },
  // Legenda da MediaTile no hover (#396), na grade da biblioteca e no seletor do editor, sobre
  // bg-white e dark:bg-gray-800. No escuro o hover segue o item do menu (#397): sobe a gray-700
  // e clareia a legenda, que no gray-800 da superfície não aparecia.
  {
    name: 'legenda da miniatura no hover',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'hover:bg-gray-200',
    minimum: 4.5,
  },
  {
    name: 'legenda da miniatura no hover',
    theme: 'escuro',
    text: 'dark:group-hover:text-gray-100',
    background: 'dark:hover:bg-gray-700',
    minimum: 4.5,
  },
  // Gráfico (#599): as séries são objeto gráfico (3:1, 1.4.11) e o texto do eixo e da dica é
  // texto, sobre o cartão (`apex-chart.css`, `Chart.tsx`, `AudienceChart.tsx`). As classes são
  // as de `fill-`/`stroke-` do CSS, escritas como `text-` para este teste. A dica no escuro tem
  // texto próprio: a cor herdada do body não chega a 4,5:1 sobre o gray-600 dela.
  {
    name: 'série de visualizações',
    theme: 'claro',
    text: 'text-primary',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'série de sessões',
    theme: 'claro',
    text: 'text-success',
    background: 'bg-white',
    minimum: 3,
  },
  {
    name: 'texto do eixo do gráfico',
    theme: 'claro',
    text: 'text-gray-500',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'texto da dica do gráfico',
    theme: 'claro',
    text: 'text-gray-600',
    background: 'bg-white',
    minimum: 4.5,
  },
  {
    name: 'série de visualizações',
    theme: 'escuro',
    text: 'dark:text-primary',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  {
    name: 'série de sessões',
    theme: 'escuro',
    text: 'dark:text-success',
    background: 'dark:bg-gray-800',
    minimum: 3,
  },
  {
    name: 'texto do eixo do gráfico',
    theme: 'escuro',
    text: 'dark:text-gray-400',
    background: 'dark:bg-gray-800',
    minimum: 4.5,
  },
  {
    name: 'texto da dica do gráfico',
    theme: 'escuro',
    text: 'dark:text-gray-100',
    background: 'dark:bg-gray-600',
    minimum: 4.5,
    ecme: 'dark:text-gray-400',
  },
];

/** Classe do Tailwind → token do globals.css: `dark:placeholder:text-gray-300` → `gray-300`.
 *  `ring-` é a marca de "hoje" do Calendar (#317), um contorno como o `outline-`. */
function token(className: string): string {
  const name = className.replace(/^(?:[\w-]+:)*(?:text|bg|outline|ring)-/, '');
  return name === 'white' ? 'neutral' : name;
}

/** Contraste de um par no tema dele; um token que falta é erro com o nome do par. */
function pairContrast(
  pair: EcmePair,
  text: string = pair.text,
  background: string = pair.background,
): number {
  const theme = THEMES[pair.theme];
  const fg = resolve(theme, token(text));
  const bg = resolve(theme, token(background));
  if (fg === undefined || bg === undefined)
    throw new Error(`${pair.name} (${pair.theme}): token ausente em ${text} ou ${background}`);
  return contrast(fg, bg);
}

describe('conversão hex', () => {
  it('lê #rrggbb e ignora o alfa de #rrggbbaa', () => {
    expect(hexToSrgb('#ff0000')).toEqual([1, 0, 0]);
    expect(hexToSrgb('#2a85ff1a')).toEqual(hexToSrgb('#2a85ff'));
    expect(() => hexToSrgb('#fff')).toThrow();
  });
});

describe('conversão OKLCH', () => {
  it('leva branco, preto e um vermelho conhecido ao sRGB', () => {
    expect(oklchToSrgb('oklch(1 0 0)').map((c) => Math.round(c * 255))).toEqual([255, 255, 255]);
    expect(oklchToSrgb('oklch(0 0 0)').map((c) => Math.round(c * 255))).toEqual([0, 0, 0]);
    // #ff0000 em OKLCH (CSS Color 4).
    expect(oklchToSrgb('oklch(0.62796 0.25768 29.2339)').map((c) => Math.round(c * 255))).toEqual([
      255, 0, 0,
    ]);
  });

  it('dá 21:1 entre branco e preto', () => {
    expect(contrast('oklch(1 0 0)', 'oklch(0 0 0)')).toBeCloseTo(21, 5);
  });
});

describe.each(Object.entries(THEMES))('tokens do tema %s', (name, theme) => {
  it.each(PAIRS[name as ThemeName])(
    '%s sobre %s chega a %d:1',
    (foreground, background, minimum) => {
      const fg = resolve(theme, foreground);
      const bg = resolve(theme, background);
      expect(fg, `--${foreground}`).toBeDefined();
      expect(bg, `--${background}`).toBeDefined();
      expect(contrast(fg!, bg!)).toBeGreaterThanOrEqual(minimum);
    },
  );
});

// Texto do body (#395): a cor vem da @layer base do globals.css, lida dali, e é conferida
// sobre os fundos que a app desenha de fato: o da página (neutral e gray-950, o body) e o
// atenuado (gray-100 e gray-800, o main).
const BODY_TEXT: Record<ThemeName, { text: string; backgrounds: readonly string[] }> = (() => {
  const apply = /\bbody\s*\{\s*@apply ([^;]+);/.exec(css)?.[1] ?? '';
  const light = /(?:^|\s)text-(gray-\d+)/.exec(apply)?.[1];
  const dark = /(?:^|\s)dark:text-(gray-\d+)/.exec(apply)?.[1];
  if (!light || !dark)
    throw new Error(`Cor do texto do body não encontrada no globals.css: ${apply}`);
  return {
    claro: { text: light, backgrounds: ['neutral', 'gray-100'] },
    escuro: { text: dark, backgrounds: ['gray-950', 'gray-800'] },
  };
})();

describe.each(Object.entries(BODY_TEXT))(
  'texto do body no tema %s',
  (name, { text, backgrounds }) => {
    it.each(backgrounds)(`${text} sobre %s chega a 4,5:1`, (background) => {
      const theme = THEMES[name as ThemeName];
      const ratio = contrast(resolve(theme, text)!, resolve(theme, background)!);
      expect(ratio, `${text} sobre ${background}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        4.5,
      );
    });
  },
);

describe('pares do Ecme como o tema os combina', () => {
  it.each(ECME_PAIRS.map((pair) => [`${pair.name} (${pair.theme})`, pair] as const))(
    '%s',
    (label, pair) => {
      const ratio = pairContrast(pair);
      expect(
        ratio,
        `${label}: ${pair.text} sobre ${pair.background} dá ${ratio.toFixed(2)}:1, abaixo de ${pair.minimum}:1`,
      ).toBeGreaterThanOrEqual(pair.minimum);
    },
  );

  it('cada substituição troca uma classe do Ecme que não chega ao mínimo', () => {
    const substituted = ECME_PAIRS.filter(
      (p) => p.ecme !== undefined || p.ecmeBackground !== undefined,
    );
    for (const pair of substituted) {
      expect(
        pairContrast(pair, pair.ecme, pair.ecmeBackground),
        `${pair.name} (${pair.theme})`,
      ).toBeLessThan(pair.minimum);
    }
  });

  it('cobre os dois temas com os mesmos usos', () => {
    const uses = (theme: ThemeName) =>
      ECME_PAIRS.filter((pair) => pair.theme === theme).map((pair) => pair.name);
    expect(uses('escuro')).toEqual(uses('claro'));
  });
});

// Gatilhos de contorno (ADR 0026; o de remoção é sólido, nos pares acima): o texto na cor sobre
// a tinta da mesma cor, que o par
// acima não mede (o alfa do `#rrggbbaa` e do `/NN` é ignorado). Aqui a tinta é mesclada ao
// fundo em que o botão aparece: no claro, o branco do próprio botão; no escuro, o cartão
// (`gray-800`, o mais claro) e a página (`gray-950`). Vale em repouso e no hover.
function mixed(theme: Theme, color: string, alpha: number, background: string): string {
  const fg = toSrgb(resolve(theme, color)!);
  const bg = toSrgb(resolve(theme, background)!);
  const channel = (i: number) =>
    Math.round((fg[i]! * alpha + bg[i]! * (1 - alpha)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

describe.each([
  ['success', successButtonClass()],
  ['warning', warningButtonClass()],
])('gatilho %s', (_name, classes) => {
  const list = classes.split(' ');
  const find = (pattern: RegExp) => {
    const found = list.map((c) => pattern.exec(c)).find((m) => m !== null);
    if (!found) throw new Error(`Sem ${pattern.source} em: ${classes}`);
    return found;
  };

  it('claro: texto na cor sobre o branco, em repouso e no hover', () => {
    const color = find(/^text-([\w-]+)$/)[1]!;
    expect(find(/^bg-([\w-]+)$/)[1]).toBe('white');
    expect(find(/^hover:bg-([\w-]+)$/)[1]).toBe('white');
    expect(contrast(resolve(light, color)!, resolve(light, 'neutral')!)).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it.each(['gray-800', 'gray-950'])('escuro: texto sobre a tinta no fundo %s', (background) => {
    const color = find(/^dark:text-([\w-]+)$/)[1]!;
    for (const pattern of [/^dark:bg-([\w-]+)\/(\d+)$/, /^dark:hover:bg-([\w-]+)\/(\d+)$/]) {
      const [, tint, percent] = find(pattern);
      const ratio = contrast(
        resolve(dark, color)!,
        mixed(dark, tint!, Number(percent) / 100, background),
      );
      expect(ratio, `${color} sobre ${tint}/${percent} em ${background}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });
});
