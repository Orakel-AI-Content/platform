// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { useState } from 'react';
import Modal from 'react-modal';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_ELEMENT_ID } from '@/components/ui/utils/modalApp';

import { GenerationDrawer, type AcceptResult } from './GenerationDrawer.tsx';
import type { AdjustRequest, GenerationResult } from './generationResult.ts';

// Geração assistida comum (#1027): pedir, ver a proposta com receita e versão, ajustar com o
// resumo anterior, aceitar sem gravar antes, descartar zerando tudo, seção ausente e motor fora.

type Output = { text: string };
type Result = GenerationResult<Output>;

const RECIPE = { id: 'example', version: 2 };
const first: Result = {
  ok: true,
  output: { text: 'Primeira proposta' },
  recipe: RECIPE,
  summary: '',
};
const second: Result = {
  ok: true,
  output: { text: 'Segunda proposta' },
  recipe: RECIPE,
  summary: 'Encurtar o texto.',
};
const third: Result = {
  ok: true,
  output: { text: 'Terceira proposta' },
  recipe: RECIPE,
  summary: 'Encurtar o texto. Tom mais leve.',
};
const engineDown: Result = {
  ok: false,
  reason: 'failure',
  message: 'O motor de geração está fora do ar.',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function Host({
  generate,
  adjust = vi.fn<(request: AdjustRequest<Output>) => Promise<Result>>(),
  onAccept = vi.fn(),
  profileHref,
}: {
  generate: () => Promise<Result>;
  adjust?: (request: AdjustRequest<Output>) => Promise<Result>;
  onAccept?: (output: Output) => void;
  profileHref?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Gerar com IA
      </button>
      <GenerationDrawer
        isOpen={open}
        title="Gerar texto"
        generate={generate}
        adjust={adjust}
        onAccept={onAccept}
        onClose={() => setOpen(false)}
        renderOutput={(output) => <p>{output.text}</p>}
        profileHref={profileHref}
      />
    </>
  );
}

let app: HTMLElement;

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(() => {
  app = document.createElement('div');
  app.id = APP_ELEMENT_ID;
  document.body.append(app);
  Modal.setAppElement(app);
});
afterEach(async () => {
  cleanup();
  await waitFor(() => expect(document.querySelector('.drawer-portal')).toBeNull());
  app.remove();
});

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gerar com IA' }));
  return screen.getByRole('dialog', { name: 'Gerar texto' });
}

describe('GenerationDrawer', () => {
  it('mostra a espera e depois a proposta, com a receita e a versão', async () => {
    const user = userEvent.setup();
    const pending = deferred<Result>();
    render(<Host generate={() => pending.promise} />, { container: app });
    const dialog = await open(user);

    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));
    expect(within(dialog).getByRole('status').textContent).toContain('Gerando a proposta…');

    pending.resolve(first);
    const proposal = await within(dialog).findByRole('region', { name: 'Proposta' });
    expect(proposal.textContent).toContain('Primeira proposta');
    expect(proposal.textContent).toContain('Receita example, versão 2');
    expect(within(dialog).getByRole('status').textContent).toBe('');
  });

  it('ajusta com a proposta atual, o comentário e o resumo da resposta anterior', async () => {
    const user = userEvent.setup();
    const adjust = vi
      .fn<(request: AdjustRequest<Output>) => Promise<Result>>()
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(third);
    render(<Host generate={() => Promise.resolve(first)} adjust={adjust} />, { container: app });
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));
    await within(dialog).findByText('Primeira proposta');

    const comment = within(dialog).getByRole('textbox', { name: 'Comentário para ajustar' });
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Pedir ajuste' }).disabled,
    ).toBe(true);
    await user.type(comment, 'Encurte');
    await user.click(within(dialog).getByRole('button', { name: 'Pedir ajuste' }));
    await within(dialog).findByText('Segunda proposta');
    expect(adjust).toHaveBeenLastCalledWith({
      currentOutput: { text: 'Primeira proposta' },
      comment: 'Encurte',
      summary: '',
    });
    expect((comment as HTMLTextAreaElement).value).toBe('');

    await user.type(comment, 'Tom mais leve');
    await user.click(within(dialog).getByRole('button', { name: 'Pedir ajuste' }));
    await within(dialog).findByText('Terceira proposta');
    expect(adjust).toHaveBeenLastCalledWith({
      currentOutput: { text: 'Segunda proposta' },
      comment: 'Tom mais leve',
      summary: 'Encurtar o texto.',
    });
  });

  it('aceitar entrega a proposta atual e fecha; nada é entregue antes', async () => {
    const user = userEvent.setup();
    const onAccept = vi.fn();
    render(
      <Host
        generate={() => Promise.resolve(first)}
        adjust={() => Promise.resolve(second)}
        onAccept={onAccept}
      />,
      { container: app },
    );
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));
    await within(dialog).findByText('Primeira proposta');
    await user.type(within(dialog).getByRole('textbox'), 'Encurte');
    await user.click(within(dialog).getByRole('button', { name: 'Pedir ajuste' }));
    await within(dialog).findByText('Segunda proposta');
    expect(onAccept).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Aceitar' }));
    expect(onAccept).toHaveBeenCalledExactlyOnceWith({ text: 'Segunda proposta' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    ['Descartar', 'Descartar'],
    ['o botão de fechar', /fechar/i],
  ])('%s não entrega e reabrir começa sem proposta e sem resumo', async (_, name) => {
    const user = userEvent.setup();
    const onAccept = vi.fn();
    const adjust = vi.fn<(request: AdjustRequest<Output>) => Promise<Result>>(() =>
      Promise.resolve(second),
    );
    render(<Host generate={() => Promise.resolve(first)} adjust={adjust} onAccept={onAccept} />, {
      container: app,
    });
    let dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));
    await within(dialog).findByText('Primeira proposta');
    await user.type(within(dialog).getByRole('textbox'), 'Encurte');
    await user.click(within(dialog).getByRole('button', { name: 'Pedir ajuste' }));
    await within(dialog).findByText('Segunda proposta');

    await user.click(within(dialog).getByRole('button', { name }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onAccept).not.toHaveBeenCalled();

    dialog = await open(user);
    expect(within(dialog).queryByRole('region', { name: 'Proposta' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Gerar proposta' })).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));
    await within(dialog).findByText('Primeira proposta');
    await user.type(within(dialog).getByRole('textbox'), 'Outro');
    await user.click(within(dialog).getByRole('button', { name: 'Pedir ajuste' }));
    await within(dialog).findByText('Segunda proposta');
    expect(adjust).toHaveBeenLastCalledWith({
      currentOutput: { text: 'Primeira proposta' },
      comment: 'Outro',
      summary: '',
    });
  });

  it('com seção ausente, lista cada seção que falta e não mostra proposta', async () => {
    const user = userEvent.setup();
    render(
      <Host
        generate={() =>
          Promise.resolve({
            ok: false,
            reason: 'missing_sections',
            missingSections: ['theme_audience', 'fact_sheet'],
          })
        }
      />,
      { container: app },
    );
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));

    const items = await within(dialog).findAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Tema e público', 'Ficha de fatos']);
    expect(within(dialog).queryByRole('region', { name: 'Proposta' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Aceitar' })).toBeNull();
    expect(within(dialog).queryByRole('link')).toBeNull();
  });

  it('com o endereço do perfil, cada seção ausente leva à âncora dela no perfil', async () => {
    const user = userEvent.setup();
    render(
      <Host
        profileHref="/sites/blog-a/perfil"
        generate={() =>
          Promise.resolve({
            ok: false,
            reason: 'missing_sections',
            missingSections: ['theme_audience', 'fact_sheet'],
          })
        }
      />,
      { container: app },
    );
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));

    const links = await within(dialog).findAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Tema e público', '/sites/blog-a/perfil#secao-theme_audience'],
      ['Ficha de fatos', '/sites/blog-a/perfil#secao-fact_sheet'],
    ]);
  });

  it('com o motor fora do ar, mostra a falha e tenta de novo', async () => {
    const user = userEvent.setup();
    const generate = vi
      .fn<() => Promise<Result>>()
      .mockResolvedValueOnce(engineDown)
      .mockResolvedValueOnce(first);
    render(<Host generate={generate} />, { container: app });
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));

    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toContain(
        'O motor de geração está fora do ar.',
      ),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Tentar de novo' }));
    await within(dialog).findByText('Primeira proposta');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByRole('alert').textContent).toBe('');
  });

  it('a falha no ajuste mantém a proposta e repete o mesmo ajuste', async () => {
    const user = userEvent.setup();
    const adjust = vi
      .fn<(request: AdjustRequest<Output>) => Promise<Result>>()
      .mockRejectedValueOnce(new Error('rede'))
      .mockResolvedValueOnce(second);
    render(<Host generate={() => Promise.resolve(first)} adjust={adjust} />, { container: app });
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));
    await within(dialog).findByText('Primeira proposta');
    await user.type(within(dialog).getByRole('textbox'), 'Encurte');
    await user.click(within(dialog).getByRole('button', { name: 'Pedir ajuste' }));

    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toContain(
        'Não foi possível concluir o pedido.',
      ),
    );
    expect(within(dialog).getByText('Primeira proposta')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Tentar de novo' }));
    await within(dialog).findByText('Segunda proposta');
    expect(adjust).toHaveBeenNthCalledWith(2, adjust.mock.calls[0]?.[0]);
  });

  it('descarta a resposta que chega depois de fechar', async () => {
    const user = userEvent.setup();
    const pending = deferred<Result>();
    const generate = vi
      .fn<() => Promise<Result>>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(second);
    render(<Host generate={generate} />, { container: app });
    let dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Gerar proposta' }));
    await user.click(within(dialog).getByRole('button', { name: /fechar/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    pending.resolve(first);

    dialog = await open(user);
    expect(within(dialog).queryByText('Primeira proposta')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Gerar proposta' })).toBeTruthy();
  });
});

describe('GenerationDrawer com lote e aceite que grava (sugestões de pauta)', () => {
  function BatchHost({
    generate,
    onAccept,
    acceptDisabled = false,
  }: {
    generate: () => Promise<Result>;
    onAccept: (output: Output) => Promise<AcceptResult>;
    acceptDisabled?: boolean;
  }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Gerar com IA
        </button>
        <GenerationDrawer
          isOpen={open}
          title="Gerar texto"
          generate={generate}
          onAccept={onAccept}
          onClose={() => setOpen(false)}
          renderOutput={(output) => <p>{output.text}</p>}
          inputs={
            <label>
              Orientação
              <input />
            </label>
          }
          generateLabel="Sugerir"
          acceptLabel="Adicionar à fila"
          acceptDisabled={acceptDisabled}
        />
      </>
    );
  }

  it('mostra os campos do pedido antes de gerar e, sem adjust, não oferece ajuste', async () => {
    const user = userEvent.setup();
    render(<BatchHost generate={() => Promise.resolve(first)} onAccept={vi.fn()} />, {
      container: app,
    });
    const dialog = await open(user);
    expect(within(dialog).getByRole('textbox', { name: 'Orientação' })).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Sugerir' }));
    await within(dialog).findByText('Primeira proposta');
    expect(within(dialog).queryByRole('textbox', { name: 'Orientação' })).toBeNull();
    expect(within(dialog).queryByRole('textbox', { name: 'Comentário para ajustar' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Pedir ajuste' })).toBeNull();
  });

  it('aceite recusado mantém o painel aberto com o motivo; aceito, fecha', async () => {
    const user = userEvent.setup();
    const saving = deferred<AcceptResult>();
    const onAccept = vi
      .fn<(output: Output) => Promise<AcceptResult>>()
      .mockResolvedValueOnce({ ok: false, message: 'Escolha o autor' })
      .mockReturnValueOnce(saving.promise);
    render(<BatchHost generate={() => Promise.resolve(first)} onAccept={onAccept} />, {
      container: app,
    });
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Sugerir' }));
    await within(dialog).findByText('Primeira proposta');

    await user.click(within(dialog).getByRole('button', { name: 'Adicionar à fila' }));
    expect(await within(dialog).findByText('Escolha o autor')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Adicionar à fila' }));
    expect(onAccept).toHaveBeenLastCalledWith({ text: 'Primeira proposta' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    saving.resolve({ ok: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('acceptDisabled desliga o aceite', async () => {
    const user = userEvent.setup();
    const onAccept = vi.fn<(output: Output) => Promise<AcceptResult>>();
    render(
      <BatchHost generate={() => Promise.resolve(first)} onAccept={onAccept} acceptDisabled />,
      { container: app },
    );
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Sugerir' }));
    await within(dialog).findByText('Primeira proposta');

    const accept = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: 'Adicionar à fila',
    });
    expect(accept.disabled).toBe(true);
  });
});
