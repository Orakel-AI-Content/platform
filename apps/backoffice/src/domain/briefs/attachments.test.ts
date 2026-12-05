import { ATTACHMENT_MAX_LENGTH } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';

import type { Executor } from '../../db/client.ts';
import type { Actor } from '../access/rbac.ts';
import { ATTACHMENT_FILE_NAME_MAX_LENGTH } from './attachment-files.ts';
import { addBriefAttachment, listBriefAttachments, removeBriefAttachment } from './attachments.ts';

// A permissão e a validação vêm antes de qualquer consulta: o executor recusa ser usado.
const untouchable = new Proxy({} as Executor, {
  get() {
    throw new Error('o domínio não deveria consultar o banco');
  },
});

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };
const nobody: Actor = { email: 'ninguem@exemplo.com', roles: [] };

const forbidden = (action: string) => ({
  ok: false,
  issues: [{ code: 'forbidden', message: `Sem permissão para ${action}`, path: [] }],
});

const add = (kind: unknown, value: unknown, fileName?: unknown) =>
  addBriefAttachment(untouchable, editor, 'exemplo-a', 1, { kind, value, fileName });

describe('anexos da pauta', () => {
  it('recusa listar sem site.read', async () => {
    await expect(listBriefAttachments(untouchable, nobody, 'exemplo-a', 1)).resolves.toEqual(
      forbidden('site.read'),
    );
  });

  it('recusa acrescentar e remover sem content.write', async () => {
    await expect(
      addBriefAttachment(untouchable, revisor, 'exemplo-a', 1, { kind: 'note', value: 'x' }),
    ).resolves.toEqual(forbidden('content.write'));
    await expect(removeBriefAttachment(untouchable, revisor, 'exemplo-a', 1, 1)).resolves.toEqual(
      forbidden('content.write'),
    );
  });

  it('recusa tipo desconhecido e valor vazio sem consultar o banco', async () => {
    await expect(add('pdf', '   ')).resolves.toMatchObject({
      ok: false,
      issues: [
        { code: 'brief.attachment_kind_invalid', path: ['kind'] },
        { code: 'brief.attachment_required', path: ['value'] },
      ],
    });
    await expect(add('note', 42)).resolves.toMatchObject({
      ok: false,
      issues: [{ code: 'brief.attachment_required' }],
    });
  });

  it('recusa texto acima do teto do contrato', async () => {
    await expect(add('reference', 'a'.repeat(ATTACHMENT_MAX_LENGTH + 1))).resolves.toMatchObject({
      ok: false,
      issues: [{ code: 'brief.attachment_too_long', path: ['value'] }],
    });
  });

  it.each(['exemplo.com/artigo', 'ftp://exemplo.com/a', 'javascript:alert(1)', 'mailto:a@b.c'])(
    'recusa link que não é URL http(s): %s',
    async (value) => {
      await expect(add('link', value)).resolves.toMatchObject({
        ok: false,
        issues: [{ code: 'brief.attachment_link_invalid', path: ['value'] }],
      });
    },
  );

  it.each(['anexo.pdf', 'anexo.docx', 'notas', '.md', '   ', 42])(
    'recusa nome de arquivo que não é .txt nem .md: %s',
    async (fileName) => {
      await expect(add('reference', 'Texto', fileName)).resolves.toMatchObject({
        ok: false,
        issues: [{ code: 'brief.attachment_file_type_invalid', path: ['fileName'] }],
      });
    },
  );

  it('recusa nome de arquivo longo demais ou em anexo que não é texto de referência', async () => {
    await expect(
      add('reference', 'Texto', `${'a'.repeat(ATTACHMENT_FILE_NAME_MAX_LENGTH)}.md`),
    ).resolves.toMatchObject({
      ok: false,
      issues: [{ code: 'brief.attachment_file_name_too_long', path: ['fileName'] }],
    });
    for (const kind of ['note', 'link']) {
      await expect(add(kind, 'https://exemplo.com', 'notas.md')).resolves.toMatchObject({
        ok: false,
        issues: [{ code: 'brief.attachment_file_kind_invalid', path: ['fileName'] }],
      });
    }
  });
});
