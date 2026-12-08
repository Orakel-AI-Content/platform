import type { Result } from '@orakel/content-model';

import type { Role } from '../../db/schema/index.ts';

// RBAC (proposta da entrada): checado no domínio e em cada route handler; o proxy do Next
// só redireciona. Uma ação nova entra aqui e no teste da matriz.

export type Action =
  | 'site.read'
  | 'site.configure'
  /** Remover a infraestrutura de um site (workspace#97): destrutivo, só do admin. */
  | 'site.destroy'
  | 'content.write'
  | 'content.amend'
  | 'content.publish'
  | 'operations.run'
  | 'release.promote'
  /** Configurar o provedor de IA da instalação inteira (workspace#200): vale para todos os sites. */
  | 'generation.configure';

export const PERMISSIONS: Record<Role, readonly Action[]> = {
  admin: [
    'site.read',
    'site.configure',
    'site.destroy',
    'content.write',
    'content.amend',
    'content.publish',
    'operations.run',
    'release.promote',
    'generation.configure',
  ],
  editor: ['site.read', 'content.write'],
  // `content.amend`: o revisor corrige o conteúdo só durante a revisão (ADR 0022), sem
  // `content.write`, que cria e edita fora dela.
  revisor: ['site.read', 'content.amend', 'content.publish'],
  operacao: ['site.read', 'site.configure', 'operations.run', 'release.promote'],
};

/** Quem age: uma pessoa (JWT do Access) ou o sistema (seed, jobs). */
export type Actor = { email: string; roles: readonly Role[] };

export const SYSTEM_ACTOR: Actor = { email: 'system', roles: ['admin'] };

/**
 * O gerador (rota interna, `GENERATOR_TOKEN`): escreve conteúdo e o envia para revisão, mas
 * nunca aprova nem publica (RN-GEN-02). O papel `editor` já não tem `content.publish`.
 */
export const GENERATOR_ACTOR: Actor = { email: 'generator', roles: ['editor'] };

export function can(actor: Actor, action: Action): boolean {
  return actor.roles.some((role) => PERMISSIONS[role].includes(action));
}

export function requireRole(actor: Actor, action: Action): Result<void> {
  return can(actor, action)
    ? { ok: true, value: undefined }
    : {
        ok: false,
        issues: [{ code: 'forbidden', message: `Sem permissão para ${action}`, path: [] }],
      };
}
