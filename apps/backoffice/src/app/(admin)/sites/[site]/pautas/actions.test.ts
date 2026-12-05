import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addBriefAttachmentAction,
  createBriefAction,
  deleteBriefAction,
  removeBriefAttachmentAction,
  reorderBriefsAction,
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
  addBriefAttachment: vi.fn(),
  removeBriefAttachment: vi.fn(),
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
}));

vi.mock('@/domain/briefs/attachments.ts', () => ({
  addBriefAttachment: mocks.addBriefAttachment,
  removeBriefAttachment: mocks.removeBriefAttachment,
}));

const editor = { email: 'editor@orakel.local', roles: ['editor'] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.currentActor.mockResolvedValue({ ok: true, value: editor });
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
