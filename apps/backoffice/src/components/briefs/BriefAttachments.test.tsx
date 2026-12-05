// @vitest-environment happy-dom
import { ATTACHMENT_MAX_LENGTH, ATTACHMENTS_MAX_COUNT } from '@orakel/generator-contract';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { EntityFormResult } from '@/components/editorial/EntityForms';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import { toast } from '@/components/ui/toast';
import { fieldLabel } from '@/test/fieldLabel.ts';

import { BriefAttachments, type BriefAttachmentView } from './BriefAttachments.tsx';

// Anexos da pauta: a lista com tipo, nome do arquivo e conteúdo; acrescentar anotação, link ou
// texto; enviar .txt/.md, que vai como texto de referência com o nome do arquivo; recusar outra
// extensão ou texto acima do teto antes do envio; remover com confirmação; no máximo de anexos,
// o aviso no lugar do acréscimo; sem `canEdit`, só a leitura.

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
});
afterEach(async () => {
  act(() => toast.removeAll());
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  cleanup();
  vi.clearAllMocks();
});

const ATTACHMENTS: BriefAttachmentView[] = [
  { id: 1, kind: 'note', value: 'Focar em iniciantes', fileName: null },
  { id: 2, kind: 'link', value: 'https://exemplo.com/adubacao', fileName: null },
  { id: 3, kind: 'reference', value: '# Notas\n\nAdubo a cada 15 dias.', fileName: 'notas.md' },
];

const added = () =>
  vi.fn<(value: unknown) => Promise<EntityFormResult>>(() =>
    Promise.resolve({ ok: true, message: 'Anexo acrescentado.' }),
  );
const removed = () =>
  vi.fn<(id: number) => Promise<ActionResult>>(() =>
    Promise.resolve({ ok: true, message: 'Anexo removido.' }),
  );

function renderAttachments(
  props: Partial<{
    attachments: BriefAttachmentView[];
    canEdit: boolean;
    add: (value: unknown) => Promise<EntityFormResult>;
    remove: (id: number) => Promise<ActionResult>;
  }> = {},
) {
  const add = props.add ?? added();
  const remove = props.remove ?? removed();
  render(
    <BriefAttachments
      attachments={props.attachments ?? ATTACHMENTS}
      canEdit={props.canEdit ?? true}
      add={add}
      remove={remove}
    />,
  );
  return { add, remove };
}

const list = () => screen.getByRole('region', { name: 'Anexos' });

const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;

const textFile = (name: string, content: string, type = 'text/plain') =>
  new File([content], name, { type });

// O arquivo é lido no navegador antes da resposta aparecer: na máquina lenta do CI, o prazo
// padrão de 1 s não basta (como o `AFTER_SAVE` do `ContentEditor`).
const AFTER_READ = { timeout: 5000 };

describe('anexos da pauta', () => {
  it('lista cada anexo com o tipo, o nome do arquivo e o conteúdo; o link abre fora', () => {
    renderAttachments();

    const items = within(list()).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('AnotaçãoFocar em iniciantes'),
      expect.stringContaining('Linkhttps://exemplo.com/adubacao'),
      expect.stringContaining('Texto de referêncianotas.md# Notas'),
    ]);
    const link = within(list()).getByRole('link', { name: 'https://exemplo.com/adubacao' });
    expect(link.getAttribute('href')).toBe('https://exemplo.com/adubacao');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(
      within(list()).getByText(`3 de ${ATTACHMENTS_MAX_COUNT}`, { exact: false }),
    ).toBeTruthy();
  });

  it('acrescenta uma anotação, um link e um texto pelo formulário e o limpa depois', async () => {
    const user = userEvent.setup();
    const { add } = renderAttachments({ attachments: [] });
    expect(screen.getByText('Nenhum anexo nesta pauta.')).toBeTruthy();

    const content = () => screen.getByLabelText<HTMLTextAreaElement>(fieldLabel('Conteúdo'));
    await user.type(content(), 'Focar em iniciantes');
    await user.click(screen.getByRole('button', { name: 'Acrescentar' }));
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith({ kind: 'note', value: 'Focar em iniciantes' }),
    );
    await waitFor(() => expect(content().value).toBe(''));

    for (const [label, kind, value] of [
      ['Link', 'link', 'https://exemplo.com'],
      ['Texto de referência', 'reference', 'Texto colado'],
    ] as const) {
      await user.click(screen.getByRole('combobox', { name: fieldLabel('Tipo') }));
      await user.click(await screen.findByText(label));
      await user.type(content(), value);
      await user.click(screen.getByRole('button', { name: 'Acrescentar' }));
      await waitFor(() => expect(add).toHaveBeenLastCalledWith({ kind, value }));
    }
  });

  it('a recusa do domínio volta no formulário', async () => {
    const user = userEvent.setup();
    const add = vi.fn(() =>
      Promise.resolve<EntityFormResult>({
        ok: false,
        message: 'Não foi possível acrescentar o anexo.',
        issues: [
          { path: ['value'], message: 'Informe um link que comece com http:// ou https://' },
        ],
      }),
    );
    renderAttachments({ add });

    await user.type(screen.getByLabelText(fieldLabel('Conteúdo')), 'exemplo.com');
    await user.click(screen.getByRole('button', { name: 'Acrescentar' }));

    expect(
      await screen.findAllByText('Informe um link que comece com http:// ou https://'),
    ).not.toHaveLength(0);
  });

  it('envia um .md ou .txt como texto de referência com o nome do arquivo', async () => {
    const user = userEvent.setup();
    const { add } = renderAttachments();
    expect(fileInput().accept).toBe('.txt,.md');

    await user.upload(fileInput(), textFile('pesquisa.md', '  # Pesquisa\n\nDados.  ', ''));
    await waitFor(
      () =>
        expect(add).toHaveBeenCalledWith({
          kind: 'reference',
          value: '# Pesquisa\n\nDados.',
          fileName: 'pesquisa.md',
        }),
      AFTER_READ,
    );

    await user.upload(fileInput(), textFile('notas.TXT', 'Notas'));
    await waitFor(
      () =>
        expect(add).toHaveBeenLastCalledWith({
          kind: 'reference',
          value: 'Notas',
          fileName: 'notas.TXT',
        }),
      AFTER_READ,
    );
  });

  it('recusa arquivo de outra extensão ou acima do teto, dizendo o motivo, sem enviar', async () => {
    // Soltar na área ignora o `accept` do campo: a tela confere a extensão.
    const user = userEvent.setup({ applyAccept: false });
    const { add } = renderAttachments();

    await user.upload(fileInput(), textFile('relatorio.pdf', 'PDF', 'application/pdf'));
    expect(
      await screen.findByText(
        '“relatorio.pdf” não é .txt ou .md: envie um arquivo de texto.',
        {},
        AFTER_READ,
      ),
    ).toBeTruthy();

    await user.upload(fileInput(), textFile('longo.md', 'a'.repeat(ATTACHMENT_MAX_LENGTH + 1)));
    expect(
      await screen.findByText(
        `“longo.md” passa de ${ATTACHMENT_MAX_LENGTH.toLocaleString('pt-BR')} caracteres.`,
        {},
        AFTER_READ,
      ),
    ).toBeTruthy();

    await user.upload(fileInput(), textFile('vazio.txt', '   '));
    expect(await screen.findByText('“vazio.txt” está vazio.', {}, AFTER_READ)).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
  });

  it('a recusa do domínio ao enviar o arquivo aparece no cartão do envio', async () => {
    const user = userEvent.setup();
    const add = vi.fn(() =>
      Promise.resolve<EntityFormResult>({
        ok: false,
        message: 'Não foi possível acrescentar o anexo.',
        issues: [{ path: [], message: 'A pauta já tem o máximo de 10 anexos' }],
      }),
    );
    renderAttachments({ add });

    await user.upload(fileInput(), textFile('notas.md', 'Notas'));

    expect(
      await screen.findByText('A pauta já tem o máximo de 10 anexos', {}, AFTER_READ),
    ).toBeTruthy();
  });

  it('remove um anexo depois de confirmar', async () => {
    const user = userEvent.setup();
    const { remove } = renderAttachments();

    await user.click(screen.getByRole('button', { name: 'Remover notas.md' }));
    expect(remove).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Remover' }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith(3));
  });

  it('a recusa ao remover aparece na lista', async () => {
    const user = userEvent.setup();
    const remove = vi.fn(() =>
      Promise.resolve<ActionResult>({ ok: false, message: 'A pauta já não aguarda' }),
    );
    renderAttachments({ remove });

    await user.click(screen.getByRole('button', { name: 'Remover Anotação' }));
    await user.click(await screen.findByRole('button', { name: 'Remover' }));

    expect(await within(list()).findByText('A pauta já não aguarda')).toBeTruthy();
  });

  it('no máximo de anexos, não oferece acrescentar e diz por quê', () => {
    const full = Array.from({ length: ATTACHMENTS_MAX_COUNT }, (_, index) => ({
      id: index + 1,
      kind: 'note' as const,
      value: `Anotação ${index + 1}`,
      fileName: null,
    }));
    renderAttachments({ attachments: full });

    expect(
      screen.getByText(
        `A pauta já tem o máximo de ${ATTACHMENTS_MAX_COUNT} anexos: remova um para acrescentar outro.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Acrescentar' })).toBeNull();
    expect(fileInput()).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Remover / })).toHaveLength(
      ATTACHMENTS_MAX_COUNT,
    );
  });

  it('sem canEdit, mostra os anexos sem as ações', () => {
    renderAttachments({ canEdit: false });

    expect(within(list()).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByRole('button')).toBeNull();
    expect(fileInput()).toBeNull();
  });
});
