// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import Modal from 'react-modal';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_ELEMENT_ID } from '@/components/ui/utils/modalApp';

import { ImageRequest } from './ImageRequest.tsx';
import type { ImageRequestActions } from './imageRequestActions.ts';
import type { UploadStatus } from './UploadQueue.tsx';

// "Pedir outra imagem" (#1204): o comentário é obrigatório; o pedido leva título e texto
// alternativo atuais; a espera e o desfecho ficam no `role="status"` do campo; pronta a mídia,
// `onReady` recebe o id e o texto alternativo novo; falha, recusa ou prazo esgotado avisam e
// não trocam nada. As actions são dublês.

const NAME = 'Pedir outra imagem para Capa?';
const KEY = 'media-originals/uploads/exemplo-a/nova.png';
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
  await waitFor(() => expect(document.querySelector('.dialog-portal')).toBeNull());
  app.remove();
});

const upload = (status: UploadStatus['status'], extra: Partial<UploadStatus> = {}) => [
  { uploadKey: KEY, status, reason: null, mediaId: null, ...extra },
];

function setup(actions: Partial<ImageRequestActions> = {}, timeoutMs?: number) {
  const user = userEvent.setup();
  const onReady = vi.fn();
  const request = vi.fn<ImageRequestActions['request']>(
    actions.request ??
      (() => Promise.resolve({ ok: true, uploadKey: KEY, alt: 'Filtro de papel' })),
  );
  const status = vi.fn<ImageRequestActions['status']>(
    actions.status ?? (() => Promise.resolve(upload('pronta', { mediaId: 42 }))),
  );
  render(
    <ImageRequest
      label="Capa"
      actions={{ request, status }}
      context={() => ({ title: 'Café coado', currentAlt: 'Xícara' })}
      onReady={onReady}
      pollMs={5}
      timeoutMs={timeoutMs}
    />,
    { container: app },
  );
  return { user, onReady, request, status };
}

const ask = async (user: ReturnType<typeof userEvent.setup>, comment: string) => {
  await user.click(screen.getByRole('button', { name: 'Pedir outra imagem' }));
  const dialog = screen.getByRole('alertdialog', { name: NAME });
  if (comment)
    await user.type(within(dialog).getByRole('textbox', { name: /Comentário/ }), comment);
  await user.click(within(dialog).getByRole('button', { name: 'Pedir imagem' }));
  return dialog;
};

const statusText = () => screen.getByRole('status').textContent;

describe('Pedir outra imagem', () => {
  it('sem comentário, não pede e mostra o erro no campo', async () => {
    const { user, request } = setup();

    const dialog = await ask(user, '   ');

    expect(request).not.toHaveBeenCalled();
    const field = within(dialog).getByRole('textbox', { name: /Comentário/ });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field);
  });

  it('pede com título, texto alternativo e comentário, espera e troca a imagem', async () => {
    let resolve: (value: UploadStatus[]) => void = () => undefined;
    const pending = new Promise<UploadStatus[]>((done) => {
      resolve = done;
    });
    const { user, request, onReady } = setup({ status: () => pending });

    await ask(user, ' Mostre o filtro ');

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(request).toHaveBeenCalledWith({
      title: 'Café coado',
      currentAlt: 'Xícara',
      comment: 'Mostre o filtro',
    });
    await waitFor(() => expect(statusText()).toBe('Preparando a imagem nova…'));
    const trigger = screen.getByRole('button', { name: 'Pedindo imagem…' });
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(trigger);

    resolve(upload('pronta', { mediaId: 42 }));

    await waitFor(() => expect(onReady).toHaveBeenCalledWith(42, 'Filtro de papel'));
    expect(statusText()).toBe('Imagem trocada. Salve para manter a troca.');
    expect(screen.getByRole('button', { name: 'Pedir outra imagem' })).toBeTruthy();
  });

  it('com o motor fora do ar, avisa e não troca', async () => {
    const { user, onReady, status } = setup({
      request: () => Promise.resolve({ ok: false, message: 'O motor de geração não respondeu.' }),
    });

    await ask(user, 'Mostre o filtro');

    await waitFor(() =>
      expect(statusText()).toBe('O motor de geração não respondeu. A imagem atual continua.'),
    );
    expect(status).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
  });

  it('com a imagem recusada, avisa o motivo e não troca', async () => {
    const { user, onReady } = setup({
      status: () => Promise.resolve(upload('recusada', { reason: 'Formato não aceito' })),
    });

    await ask(user, 'Mostre o filtro');

    await waitFor(() =>
      expect(statusText()).toBe(
        'A imagem nova foi recusada: Formato não aceito. A imagem atual continua.',
      ),
    );
    expect(onReady).not.toHaveBeenCalled();
  });

  it('passado o prazo sem a mídia pronta, avisa e não troca', async () => {
    const { user, onReady } = setup({ status: () => Promise.resolve(upload('processando')) }, 0);

    await ask(user, 'Mostre o filtro');

    await waitFor(() =>
      expect(statusText()).toBe(
        'A imagem nova ainda não ficou pronta. Tente de novo mais tarde. A imagem atual continua.',
      ),
    );
    expect(onReady).not.toHaveBeenCalled();
  });

  it('é operável só com o teclado', async () => {
    const { user, request } = setup();

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pedir outra imagem' }));
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('alertdialog', { name: NAME });
    within(dialog)
      .getByRole('textbox', { name: /Comentário/ })
      .focus();
    await user.keyboard('Mostre o filtro');
    within(dialog).getByRole('button', { name: 'Pedir imagem' }).focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(request).toHaveBeenCalled());
  });
});
