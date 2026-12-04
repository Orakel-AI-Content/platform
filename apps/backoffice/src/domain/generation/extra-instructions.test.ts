import { EXTRA_INSTRUCTIONS_MAX_LENGTH } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';

import type { Executor } from '../../db/client.ts';
import type { Actor } from '../access/rbac.ts';
import {
  EXTRA_INSTRUCTION_KINDS,
  getExtraInstructions,
  isExtraInstructionKind,
  saveExtraInstruction,
  saveExtraInstructions,
  type ExtraInstructionKind,
} from './extra-instructions.ts';

// A permissão e a validação vêm antes de qualquer consulta: o executor recusa ser usado.
const untouchable = new Proxy({} as Executor, {
  get() {
    throw new Error('o domínio não deveria consultar o banco');
  },
});

const editor: Actor = { email: 'editor@exemplo.com', roles: ['editor'] };
const revisor: Actor = { email: 'revisor@exemplo.com', roles: ['revisor'] };
const nobody: Actor = { email: 'ninguem@exemplo.com', roles: [] };

describe('instruções extras', () => {
  it('tem os cinco tipos do R1', () => {
    expect(EXTRA_INSTRUCTION_KINDS).toEqual(['article', 'author', 'taxonomy', 'policies', 'seo']);
    expect(isExtraInstructionKind('seo')).toBe(true);
    expect(isExtraInstructionKind('site_profile')).toBe(false);
  });

  it('recusa gravar sem content.write', async () => {
    await expect(
      saveExtraInstruction(untouchable, revisor, 'exemplo-a', 'article', 'Tom leve.'),
    ).resolves.toEqual({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para content.write', path: [] }],
    });
  });

  it('recusa ler sem site.read', async () => {
    await expect(getExtraInstructions(untouchable, nobody, 'exemplo-a')).resolves.toEqual({
      ok: false,
      issues: [{ code: 'forbidden', message: 'Sem permissão para site.read', path: [] }],
    });
  });

  it('recusa tipo de texto fora dos cinco antes de consultar o banco', async () => {
    await expect(
      saveExtraInstruction(
        untouchable,
        editor,
        'exemplo-a',
        'site_profile' as ExtraInstructionKind,
        'x',
      ),
    ).resolves.toMatchObject({
      ok: false,
      issues: [{ code: 'extra_instruction.unknown_kind', path: ['kind'] }],
    });
  });

  it('recusa texto acima do teto do contrato apontando o campo', async () => {
    const long = 'x'.repeat(EXTRA_INSTRUCTIONS_MAX_LENGTH + 1);
    await expect(
      saveExtraInstruction(untouchable, editor, 'exemplo-a', 'seo', long),
    ).resolves.toMatchObject({
      ok: false,
      issues: [{ code: 'extra_instruction.too_long', path: ['body'] }],
    });
  });

  it('recusa salvar os cinco sem content.write', async () => {
    await expect(
      saveExtraInstructions(untouchable, revisor, 'exemplo-a', { article: 'Tom leve.' }),
    ).resolves.toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
  });

  it('salvar os cinco aponta cada tipo acima do teto no próprio campo, sem consultar o banco', async () => {
    const long = 'x'.repeat(EXTRA_INSTRUCTIONS_MAX_LENGTH + 1);
    await expect(
      saveExtraInstructions(untouchable, editor, 'exemplo-a', {
        article: 'Curto.',
        author: long,
        seo: `  ${long}  `,
      }),
    ).resolves.toMatchObject({
      ok: false,
      issues: [
        { code: 'extra_instruction.too_long', path: ['author'] },
        { code: 'extra_instruction.too_long', path: ['seo'] },
      ],
    });
  });
});
