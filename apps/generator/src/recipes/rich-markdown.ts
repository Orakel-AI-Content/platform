// Markdown restrito ↔ texto rico do @orakel/content-model/v1. Nas receitas de escrita e correção,
// o modelo escreve o texto rico como Markdown numa string, e a etapa o converte aqui, sem LLM.
// O schema com a árvore do texto rico (uniões dentro de uniões) passa do limite da gramática
// compilada da saída estruturada da Anthropic, que recusa a chamada com 400 ("The compiled
// grammar is too large"); com a string, o schema fica raso.
//
// O subconjunto é o que o texto rico tem e nada mais: intertítulo (`##` nível 2, `###` ou mais
// nível 3), parágrafo, lista (`- ` ou `1. `), `**negrito**`, `*itálico*`, `` `código` `` e
// `[texto](endereço)`. Barra invertida escapa o caractere seguinte. O resto é texto literal: HTML
// nunca vira marcação. O endereço do link não é conferido aqui: quem converte valida o resultado
// pelo schema do bloco (`HrefSchema`).
import { MARKS, type Inline, type RichText } from '@orakel/content-model/v1';

type Mark = (typeof MARKS)[number];
type TextInline = Extract<Inline, { type: 'text' }>;
type RichTextNode = RichText[number];

/** Caracteres que a barra invertida escapa; antes de outro, ela fica como está. */
const ESCAPABLE = new Set(['\\', '*', '`', '[', ']', '(', ')', '#', '-', '+', '.', '_', '!', '>']);

function withMark(marks: ReadonlySet<Mark>, mark: Mark): ReadonlySet<Mark> {
  return new Set([...marks, mark]);
}

function textInline(text: string, marks: ReadonlySet<Mark>): TextInline {
  const sorted = MARKS.filter((mark) => marks.has(mark));
  return sorted.length === 0 ? { type: 'text', text } : { type: 'text', text, marks: sorted };
}

function sameMarks(a: TextInline, b: TextInline): boolean {
  return (a.marks ?? []).join() === (b.marks ?? []).join();
}

/** Acrescenta os trechos, juntando texto vizinho com as mesmas marcas. */
function append(out: Inline[], inlines: readonly Inline[]): void {
  for (const inline of inlines) {
    const last = out.at(-1);
    if (inline.type === 'text' && last?.type === 'text' && sameMarks(last, inline)) {
      out[out.length - 1] = { ...last, text: last.text + inline.text };
    } else {
      out.push(inline);
    }
  }
}

/**
 * Onde fecha o delimitador aberto antes de `from`, ou -1. `**` fecha onde não vem outro `*` depois
 * (em `***x***`, o negrito leva o itálico dentro); `*` fecha sozinho, fora de `**`.
 */
function closing(source: string, from: number, delimiter: '**' | '*'): number {
  for (let p = from; p < source.length; p++) {
    if (source[p] === '\\') {
      p++;
      continue;
    }
    if (source[p] !== '*') continue;
    if (delimiter === '**') {
      if (source[p + 1] === '*' && source[p + 2] !== '*') return p;
    } else if (source[p + 1] !== '*' && source[p - 1] !== '*') {
      return p;
    }
  }
  return -1;
}

/** `[rótulo](endereço)` a partir de `start`, com parênteses equilibrados no endereço. */
function linkAt(
  source: string,
  start: number,
): { label: string; href: string; end: number } | undefined {
  let p = start + 1;
  while (p < source.length && source[p] !== ']') {
    if (source[p] === '[') return undefined;
    p += source[p] === '\\' ? 2 : 1;
  }
  if (p >= source.length || source[p + 1] !== '(') return undefined;
  const label = source.slice(start + 1, p);
  let depth = 0;
  for (let q = p + 2; q < source.length; q++) {
    if (source[q] === '(') depth++;
    if (source[q] === ')') {
      if (depth === 0) {
        const href = source.slice(p + 2, q).trim();
        if (label.trim() === '' || href === '' || /\s/u.test(href)) return undefined;
        return { label, href, end: q + 1 };
      }
      depth--;
    }
  }
  return undefined;
}

function parseInlines(source: string, marks: ReadonlySet<Mark>, allowLinks: boolean): Inline[] {
  const out: Inline[] = [];
  let buffer = '';
  const flush = () => {
    if (buffer !== '') append(out, [textInline(buffer, marks)]);
    buffer = '';
  };
  let i = 0;
  while (i < source.length) {
    const char = source[i]!;
    const next = source[i + 1];
    if (char === '\\' && next !== undefined && ESCAPABLE.has(next)) {
      buffer += next;
      i += 2;
      continue;
    }
    if (char === '`') {
      const end = source.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        append(out, [textInline(source.slice(i + 1, end), withMark(marks, 'code'))]);
        i = end + 1;
        continue;
      }
    }
    if (char === '*') {
      const delimiter = next === '*' ? '**' : '*';
      const end = closing(source, i + delimiter.length, delimiter);
      if (end > i + delimiter.length) {
        flush();
        const mark = delimiter === '**' ? 'bold' : 'italic';
        append(
          out,
          parseInlines(source.slice(i + delimiter.length, end), withMark(marks, mark), allowLinks),
        );
        i = end + delimiter.length;
        continue;
      }
      buffer += delimiter;
      i += delimiter.length;
      continue;
    }
    if (char === '[' && allowLinks) {
      const link = linkAt(source, i);
      const children = link === undefined ? [] : parseInlines(link.label, marks, false);
      if (link !== undefined && children.length > 0) {
        flush();
        out.push({ type: 'link', href: link.href, children: children as TextInline[] });
        i = link.end;
        continue;
      }
    }
    buffer += char;
    i++;
  }
  flush();
  return out;
}

/** Uma linha só: quebra de linha e espaços repetidos viram um espaço. */
function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** Os trechos de uma linha de Markdown (resposta de FAQ, citação); vazia devolve lista vazia. */
export function markdownToInlines(markdown: string): Inline[] {
  return parseInlines(oneLine(markdown), new Set(), true);
}

const HEADING = /^(#{1,6})(?:\s+(.*))?$/u;
const BULLET = /^\s*[-*+]\s+(.*)$/u;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/u;

/**
 * O texto rico de um Markdown de vários parágrafos. Linhas seguidas formam um parágrafo; linha em
 * branco separa. Linha recuada depois de um item continua o item. Nó sem texto é descartado, e o
 * resultado pode sair vazio: quem converte valida.
 */
export function markdownToRichText(markdown: string): RichText {
  const nodes: RichTextNode[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | undefined;

  const closeParagraph = () => {
    const children = markdownToInlines(paragraph.join(' '));
    if (children.length > 0) nodes.push({ type: 'paragraph', children });
    paragraph = [];
  };
  const closeList = () => {
    if (list !== undefined) {
      const items = list.items.map(markdownToInlines).filter((item) => item.length > 0);
      if (items.length > 0) nodes.push({ type: 'list', ordered: list.ordered, items });
    }
    list = undefined;
  };
  const item = (ordered: boolean, text: string) => {
    closeParagraph();
    if (list?.ordered !== ordered) {
      closeList();
      list = { ordered, items: [] };
    }
    list.items.push(text);
  };

  for (const line of markdown.replace(/\r\n?/gu, '\n').split('\n')) {
    const heading = HEADING.exec(line);
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (line.trim() === '') {
      closeParagraph();
      closeList();
    } else if (heading !== null) {
      closeParagraph();
      closeList();
      const children = markdownToInlines(heading[2] ?? '');
      if (children.length > 0) {
        nodes.push({ type: 'heading', level: heading[1]!.length <= 2 ? 2 : 3, children });
      }
    } else if (bullet !== null) {
      item(false, bullet[1]!);
    } else if (numbered !== null) {
      item(true, numbered[1]!);
    } else if (list !== undefined && /^\s/u.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
    } else {
      closeList();
      paragraph.push(line.trim());
    }
  }
  closeParagraph();
  closeList();
  return nodes;
}

/** O texto do trecho escapado, numa linha; o espaço das pontas fica (separa do trecho vizinho). */
function escapeText(text: string): string {
  return text.replace(/\s+/gu, ' ').replace(/[\\`*[\]]/gu, '\\$&');
}

function textToMarkdown({ text, marks = [] }: TextInline): string {
  // Código com crase dentro não tem como ficar em código: vai como texto, com as outras marcas.
  const code = marks.includes('code') && !text.includes('`');
  let markdown = code ? `\`${oneLine(text)}\`` : escapeText(text);
  if (marks.includes('italic')) markdown = `*${markdown}*`;
  if (marks.includes('bold')) markdown = `**${markdown}**`;
  return markdown;
}

/** Uma linha de Markdown com os trechos: o inverso do `markdownToInlines`. */
export function inlinesToMarkdown(inlines: readonly Inline[]): string {
  return inlines
    .map((inline) =>
      inline.type === 'link'
        ? `[${inline.children.map(textToMarkdown).join('')}](${inline.href.replace(/\s/gu, '%20')})`
        : textToMarkdown(inline),
    )
    .join('');
}

/** Linha que começaria um intertítulo ou um item ganha o escape, para continuar parágrafo. */
function guardLineStart(line: string): string {
  return line.replace(/^(#|[-+](?=\s))/u, '\\$1').replace(/^(\d+)([.)])(?=\s)/u, '$1\\$2');
}

/** O Markdown de um texto rico: o inverso do `markdownToRichText`. */
export function richTextToMarkdown(content: RichText): string {
  return content
    .map((node) => {
      switch (node.type) {
        case 'heading':
          return `${node.level === 2 ? '##' : '###'} ${inlinesToMarkdown(node.children)}`;
        case 'paragraph':
          return guardLineStart(inlinesToMarkdown(node.children));
        case 'list':
          return node.items
            .map((item, index) => {
              const marker = node.ordered ? `${String(index + 1)}.` : '-';
              return `${marker} ${inlinesToMarkdown(item)}`;
            })
            .join('\n');
      }
    })
    .join('\n\n');
}
