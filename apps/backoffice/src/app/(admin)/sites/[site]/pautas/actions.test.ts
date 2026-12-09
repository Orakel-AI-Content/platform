import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addBriefAttachmentAction,
  createBriefAction,
  deleteBriefAction,
  discardBriefAction,
  produceBriefAction,
  produceNewBriefAction,
  removeBriefAttachmentAction,
  reorderBriefsAction,
  retryBriefAction,
  updateBriefAction,
} from './actions.ts';

// As actions só traduzem: sessão → recusa, Result do domínio → issues (formulário) ou mensagem
// (lista), sucesso → revalida a tela. Regras e permissão estão no contrato do domínio
// (briefs.contract).

const mocks = vi.hoisted(() => ({
  currentActor: vi.fn(),
  revalidatePath: vi.fn(),
  createBrief: vi.fn(),
  updateBrief: vi.fn(),
  deleteBrief: vi.fn(),
  reorderBriefs: vi.fn(),
  retryBrief: vi.fn(),
  discardBrief: vi.fn(),
  addBriefAttachment: vi.fn(),
  removeBriefAttachment: vi.fn(),
  dispatchBrief: vi.fn(),
  produceArticle: vi.fn(),
  env: {},
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/auth/request-actor.ts', () => ({ currentActor: mocks.currentActor }));
vi.mock('@/db/client.ts', () => ({
  getDb: () => ({ db: { transaction: (fn: (tx: unknown) => unknown) => fn('tx') } }),
}));
vi.mock('@/domain/briefs/briefs.ts', () => ({
  createBrief: mocks.createBrief,
  updateBrief: mocks.updateBrief,
  deleteBrief: mocks.deleteBrief,
  reorderBriefs: mocks.reorderBriefs,
  retryBrief: mocks.retryBrief,
  discardBrief: mocks.discardBrief,
}));

vi.mock('@/domain/briefs/dispatch.ts', () => ({ dispatchBrief: mocks.dispatchBrief }));
vi.mock('@/domain/generator/client.ts', () => ({ produceArticle: mocks.produceArticle }));
vi.mock('@/env.ts', () => ({ getEnv: () => mocks.env }));

vi.mock('@/domain/briefs/attachments.ts', () => ({
  addBriefAttachment: mocks.addBriefAttachment,
  removeBriefAttachment: mocks.removeBriefAttachment,
}));

const editor = { email: 'editor@orakel.local', roles: ['editor'] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.currentActor.mockResolvedValue({ ok: true, value: editor });
  mocks.env = {
    GENERATOR_SERVICE_URL: 'http://motor:8080',
    GENERATOR_SERVICE_TOKEN: 'token-de-teste',
    GENERATOR_ARTICLE_PIPELINE: 'example',
  };
});

describe('createBriefAction', () => {
  it('delega ao domínio na transação, só com tema e autor, e revalida a tela', async () => {
    mocks.createBrief.mockResolvedValue({ ok: true, value: { id: 1 } });

    const result = await createBriefAction('exemplo-a', { topic: 'Café', authorId: 3, extra: 1 });

    expect(mocks.createBrief).toHaveBeenCalledWith('tx', editor, 'exemplo-a', {
      topic: 'Café',
      authorId: 3,
    });
    expect(result).toEqual({ ok: true, message: 'Pauta cadastrada no fim da fila.' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('recusa do domínio volta como issues do campo, sem revalidar', async () => {
    mocks.createBrief.mockResolvedValue({
      ok: false,
      issues: [{ code: 'brief.topic_required', message: 'Informe o tema', path: ['topic'] }],
    });

    const result = await createBriefAction('exemplo-a', { topic: '' });

    expect(result).toEqual({
      ok: false,
      message: 'Não foi possível cadastrar a pauta.',
      issues: [{ path: ['topic'], message: 'Informe o tema' }],
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('sem sessão, recusa sem chamar o domínio', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    const result = await createBriefAction('exemplo-a', {});

    expect(result).toEqual({ ok: false, message: 'Sessão inválida; entre de novo.', issues: [] });
    expect(mocks.createBrief).not.toHaveBeenCalled();
  });
});

describe('updateBriefAction', () => {
  it('delega a pauta e o valor ao domínio e revalida a tela', async () => {
    mocks.updateBrief.mockResolvedValue({ ok: true, value: { id: 5 } });

    const result = await updateBriefAction('exemplo-a', 5, { topic: 'Moagem', authorId: 2 });

    expect(mocks.updateBrief).toHaveBeenCalledWith('tx', editor, 'exemplo-a', 5, {
      topic: 'Moagem',
      authorId: 2,
    });
    expect(result).toEqual({ ok: true, message: 'Pauta salva.' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('pauta que já não aguarda: a recusa vai para o resumo, sem caminho', async () => {
    mocks.updateBrief.mockResolvedValue({
      ok: false,
      issues: [{ code: 'brief.not_waiting', message: 'A pauta já entrou em produção', path: [] }],
    });

    const result = await updateBriefAction('exemplo-a', 5, { topic: 'Moagem', authorId: 2 });

    expect(result).toEqual({
      ok: false,
      message: 'Não foi possível salvar a pauta.',
      issues: [{ path: [], message: 'A pauta já entrou em produção' }],
    });
  });
});

describe('deleteBriefAction', () => {
  it('exclui pelo domínio e revalida a tela', async () => {
    mocks.deleteBrief.mockResolvedValue({ ok: true, value: undefined });

    const result = await deleteBriefAction('exemplo-a', 5);

    expect(mocks.deleteBrief).toHaveBeenCalledWith('tx', editor, 'exemplo-a', 5);
    expect(result).toEqual({ ok: true, message: 'Pauta excluída.' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('recusa do domínio vira a mensagem da lista', async () => {
    mocks.deleteBrief.mockResolvedValue({
      ok: false,
      issues: [{ code: 'brief.not_found', message: 'Pauta 5 não encontrada', path: [] }],
    });

    const result = await deleteBriefAction('exemplo-a', 5);

    expect(result).toEqual({ ok: false, message: 'Pauta 5 não encontrada' });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe.each([
  ['retryBriefAction', retryBriefAction, 'retryBrief', 'A pauta voltou a aguardar na fila.'],
  ['discardBriefAction', discardBriefAction, 'discardBrief', 'Pauta descartada.'],
] as const)('%s', (_name, action, domain, success) => {
  it('delega a pauta ao domínio e revalida a tela', async () => {
    mocks[domain].mockResolvedValue({ ok: true, value: undefined });

    const result = await action('exemplo-a', 5);

    expect(mocks[domain]).toHaveBeenCalledWith('tx', editor, 'exemplo-a', 5);
    expect(result).toEqual({ ok: true, message: success });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('pauta que não está parada: a recusa do domínio vira a mensagem, sem revalidar', async () => {
    mocks[domain].mockResolvedValue({
      ok: false,
      issues: [{ code: 'brief.not_stopped', message: 'A pauta não está parada', path: [] }],
    });

    const result = await action('exemplo-a', 5);

    expect(result).toEqual({ ok: false, message: 'A pauta não está parada' });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('sem sessão, recusa sem chamar o domínio', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    const result = await action('exemplo-a', 5);

    expect(result).toEqual({ ok: false, message: 'Sessão inválida; entre de novo.' });
    expect(mocks[domain]).not.toHaveBeenCalled();
  });
});

describe('reorderBriefsAction', () => {
  it('manda a fila inteira na nova ordem e revalida a tela', async () => {
    mocks.reorderBriefs.mockResolvedValue({ ok: true, value: undefined });

    const result = await reorderBriefsAction('exemplo-a', [3, 1, 2]);

    expect(mocks.reorderBriefs).toHaveBeenCalledWith('tx', editor, 'exemplo-a', [3, 1, 2]);
    expect(result).toEqual({ ok: true, message: 'Ordem da fila salva.' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('fila velha: a recusa do domínio vira a mensagem, sem revalidar', async () => {
    mocks.reorderBriefs.mockResolvedValue({
      ok: false,
      issues: [{ code: 'brief.stale_order', message: 'A fila mudou', path: ['briefIds'] }],
    });

    const result = await reorderBriefsAction('exemplo-a', [1, 2]);

    expect(result).toEqual({ ok: false, message: 'A fila mudou' });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('sem sessão, recusa sem chamar o domínio', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    const result = await reorderBriefsAction('exemplo-a', [1]);

    expect(result).toEqual({ ok: false, message: 'Sessão inválida; entre de novo.' });
    expect(mocks.reorderBriefs).not.toHaveBeenCalled();
  });
});

describe('addBriefAttachmentAction', () => {
  it('delega ao domínio só com tipo, texto e nome do arquivo, e revalida a pauta', async () => {
    mocks.addBriefAttachment.mockResolvedValue({ ok: true, value: { id: 9 } });

    const result = await addBriefAttachmentAction('exemplo-a', 4, {
      kind: 'reference',
      value: '# Notas',
      fileName: 'notas.md',
      extra: 1,
    });

    expect(mocks.addBriefAttachment).toHaveBeenCalledWith('tx', editor, 'exemplo-a', 4, {
      kind: 'reference',
      value: '# Notas',
      fileName: 'notas.md',
    });
    expect(result).toEqual({ ok: true, message: 'Anexo acrescentado.' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas/4');
  });

  it('recusa do domínio volta como issues, sem revalidar', async () => {
    mocks.addBriefAttachment.mockResolvedValue({
      ok: false,
      issues: [{ code: 'brief.attachments_limit', message: 'Máximo de 10 anexos', path: [] }],
    });

    const result = await addBriefAttachmentAction('exemplo-a', 4, { kind: 'note', value: 'x' });

    expect(result).toEqual({
      ok: false,
      message: 'Não foi possível acrescentar o anexo.',
      issues: [{ path: [], message: 'Máximo de 10 anexos' }],
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('sem sessão, recusa sem chamar o domínio', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    expect(await addBriefAttachmentAction('exemplo-a', 4, {})).toEqual({
      ok: false,
      message: 'Sessão inválida; entre de novo.',
      issues: [],
    });
    expect(mocks.addBriefAttachment).not.toHaveBeenCalled();
  });
});

describe('removeBriefAttachmentAction', () => {
  it('remove pelo domínio e revalida a pauta', async () => {
    mocks.removeBriefAttachment.mockResolvedValue({ ok: true, value: undefined });

    expect(await removeBriefAttachmentAction('exemplo-a', 4, 9)).toEqual({
      ok: true,
      message: 'Anexo removido.',
    });
    expect(mocks.removeBriefAttachment).toHaveBeenCalledWith('tx', editor, 'exemplo-a', 4, 9);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas/4');
  });

  it('a primeira recusa do domínio vira a mensagem', async () => {
    mocks.removeBriefAttachment.mockResolvedValue({
      ok: false,
      issues: [{ code: 'brief.not_waiting', message: 'A pauta já não aguarda', path: [] }],
    });

    expect(await removeBriefAttachmentAction('exemplo-a', 4, 9)).toEqual({
      ok: false,
      message: 'A pauta já não aguarda',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

const notWaiting = {
  ok: false,
  issues: [{ code: 'brief.not_waiting', message: 'A pauta já entrou em produção', path: [] }],
};

describe('produceBriefAction', () => {
  it('dispara pelo domínio com o motor e o pipeline da configuração e revalida a tela', async () => {
    mocks.dispatchBrief.mockResolvedValue({ ok: true, value: { id: 5 } });
    mocks.produceArticle.mockResolvedValue({ ok: true, value: { productionId: 'p-1' } });

    const result = await produceBriefAction('exemplo-a', 5);

    expect(mocks.dispatchBrief).toHaveBeenCalledWith('tx', editor, 'exemplo-a', 5, {
      produce: expect.any(Function) as unknown,
      pipelineId: 'example',
    });
    const { produce } = mocks.dispatchBrief.mock.calls[0]?.[4] as {
      produce: (request: unknown) => Promise<unknown>;
    };
    await produce({ siteId: 'exemplo-a' });
    expect(mocks.produceArticle).toHaveBeenCalledWith(
      { baseUrl: 'http://motor:8080', token: 'token-de-teste' },
      { siteId: 'exemplo-a' },
    );
    expect(result).toEqual({ ok: true, message: 'Produção da pauta disparada.' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('sem o motor configurado, passa `produce` nulo e o domínio recusa', async () => {
    mocks.env = { GENERATOR_ARTICLE_PIPELINE: 'example' };
    mocks.dispatchBrief.mockResolvedValue({
      ok: false,
      issues: [
        {
          code: 'brief.generator_not_configured',
          message: 'O motor de geração não está configurado no Backoffice',
          path: [],
        },
      ],
    });

    const result = await produceBriefAction('exemplo-a', 5);

    expect(mocks.dispatchBrief).toHaveBeenCalledWith('tx', editor, 'exemplo-a', 5, {
      produce: null,
      pipelineId: 'example',
    });
    expect(result).toEqual({
      ok: false,
      message: 'O motor de geração não está configurado no Backoffice',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('pauta que já não aguarda (ou sem content.write): a recusa do domínio vira a mensagem', async () => {
    mocks.dispatchBrief.mockResolvedValue(notWaiting);

    const result = await produceBriefAction('exemplo-a', 5);

    expect(result).toEqual({ ok: false, message: 'A pauta já entrou em produção' });
  });

  it('sem sessão, recusa sem chamar o domínio', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    const result = await produceBriefAction('exemplo-a', 5);

    expect(result).toEqual({ ok: false, message: 'Sessão inválida; entre de novo.' });
    expect(mocks.dispatchBrief).not.toHaveBeenCalled();
  });
});

describe('produceNewBriefAction', () => {
  it('cadastra a pauta com tema e autor e dispara a pauta criada', async () => {
    mocks.createBrief.mockResolvedValue({ ok: true, value: { id: 9 } });
    mocks.dispatchBrief.mockResolvedValue({ ok: true, value: { id: 9 } });

    const result = await produceNewBriefAction('exemplo-a', { topic: 'Café', authorId: 3 });

    expect(mocks.createBrief).toHaveBeenCalledWith('tx', editor, 'exemplo-a', {
      topic: 'Café',
      authorId: 3,
    });
    expect(mocks.dispatchBrief).toHaveBeenCalledWith('tx', editor, 'exemplo-a', 9, {
      produce: expect.any(Function) as unknown,
      pipelineId: 'example',
    });
    expect(result).toEqual({ ok: true, message: 'Pauta cadastrada e produção disparada.' });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('tema vazio: a recusa do cadastro volta no campo, sem disparar', async () => {
    mocks.createBrief.mockResolvedValue({
      ok: false,
      issues: [{ code: 'brief.topic_required', message: 'Informe o tema', path: ['topic'] }],
    });

    const result = await produceNewBriefAction('exemplo-a', { topic: '', authorId: 3 });

    expect(result).toEqual({
      ok: false,
      message: 'Não foi possível cadastrar a pauta.',
      issues: [{ path: ['topic'], message: 'Informe o tema' }],
    });
    expect(mocks.dispatchBrief).not.toHaveBeenCalled();
  });

  it('falha do motor: a pauta fica cadastrada, a tela revalida e o motivo volta', async () => {
    mocks.createBrief.mockResolvedValue({ ok: true, value: { id: 9 } });
    mocks.dispatchBrief.mockResolvedValue({
      ok: false,
      issues: [{ code: 'brief.generator_unreachable', message: 'O motor não respondeu', path: [] }],
    });

    const result = await produceNewBriefAction('exemplo-a', { topic: 'Café', authorId: 3 });

    expect(result).toEqual({
      ok: false,
      created: true,
      message:
        'A pauta foi cadastrada e continua aguardando na fila, mas a produção não foi disparada: O motor não respondeu',
      issues: [],
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/sites/exemplo-a/pautas');
  });

  it('sem sessão, recusa sem cadastrar', async () => {
    mocks.currentActor.mockResolvedValue({ ok: false, issues: [] });

    const result = await produceNewBriefAction('exemplo-a', { topic: 'Café', authorId: 3 });

    expect(result).toEqual({ ok: false, message: 'Sessão inválida; entre de novo.', issues: [] });
    expect(mocks.createBrief).not.toHaveBeenCalled();
  });
});
