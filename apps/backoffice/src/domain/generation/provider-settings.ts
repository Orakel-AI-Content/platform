import type { SettingsProvider, SettingsResponse } from '@orakel/generator-contract';

import { requireRole, type Actor } from '../access/rbac.ts';
import { getSettings, type GeneratorClientOptions } from '../generator/client.ts';
import { OTHER_KIND, RECIPE_KINDS } from './generation-kinds.ts';

// Configuração do provedor de IA (workspace#200): vale para a instalação inteira, fica no motor
// e só o `admin` a vê (`generation.configure`). A permissão vem antes de qualquer chamada ao
// motor. A resposta do motor nunca leva chave de provedor, e nada dela é registrado em log aqui.

/**
 * Desfecho da leitura: `forbidden` sem chamar o motor; `unavailable` com o motor não configurado
 * neste ambiente, fora do ar ou fora do contrato; `ok` com a configuração em vigor e os
 * provedores.
 */
export type ProviderSettingsRead =
  | { status: 'forbidden' }
  | { status: 'unavailable' }
  | { status: 'ok'; settings: SettingsResponse };

/** A configuração em vigor, lida do motor, se o `actor` pode configurar o provedor de IA. */
export async function readProviderSettings(
  actor: Actor,
  options: GeneratorClientOptions | null,
): Promise<ProviderSettingsRead> {
  if (!requireRole(actor, 'generation.configure').ok) return { status: 'forbidden' };
  if (options === null) return { status: 'unavailable' };
  const result = await getSettings(options);
  return result.ok ? { status: 'ok', settings: result.value } : { status: 'unavailable' };
}

/** Nome de cada provedor como a pessoa o lê; `fixture` é o modo simulado da instalação. */
export const PROVIDER_LABEL: Record<SettingsProvider | 'fixture', string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  fixture: 'Simulado (fixture)',
};

/**
 * Tipo de texto de uma receita: o nome da tabela de tipos quando ela tem um próprio; senão, o id
 * da receita, para quem configura saber qual receita usa qual modelo (e não "Outros").
 */
export function recipeLabel(recipeId: string): string {
  const kind = Object.hasOwn(RECIPE_KINDS, recipeId) ? RECIPE_KINDS[recipeId] : undefined;
  return kind === undefined || kind === OTHER_KIND ? recipeId : kind;
}
