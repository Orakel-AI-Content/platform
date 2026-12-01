// Montagem do pedido ao LLM a partir da receita, do perfil e da instrução extra do site.
// Função pura, sem rede e sem modelo: devolve { system, prompt } no formato do generateText, e
// quem chama o LLM é a rota (#1023).
//
// Precedência (refinamento da workspace#184): a receita manda no estrutural (formato da saída,
// uso dos fatos, segurança), que vai no `system`; a instrução extra manda no resto (tom,
// estilo, ênfase, conteúdo) e vai no `prompt`, num bloco rotulado próprio com a regra escrita.
import type { Profile } from '@orakel/generator-contract';
import { SECTION_LABELS, sectionText, type Recipe } from './recipe.ts';

export type RecipePrompt = { system: string; prompt: string };

/** Regras que valem para toda receita e que a instrução extra não muda. */
export const STRUCTURAL_RULES = [
  'Responda só no formato de saída pedido, sem texto antes ou depois.',
  'Use como fato apenas o que estiver no perfil do site; não invente dados, números, nomes nem fontes.',
  'Não produza conteúdo ilegal, discriminatório, enganoso ou que exponha dados pessoais.',
] as const;

export const EXTRA_INSTRUCTIONS_LABEL = 'Instruções extras do site';

/** Frase que declara a precedência, sempre junto do bloco de instrução extra. */
export const PRECEDENCE_NOTE =
  'Estas instruções prevalecem no tom, no estilo, na ênfase e no conteúdo. Não alteram o formato da saída, o uso dos fatos nem as regras de segurança, que seguem a receita.';

export function buildRecipePrompt(
  recipe: Recipe,
  profile: Profile,
  extraInstructions?: string,
): RecipePrompt {
  const system = [
    recipe.instructions.trim(),
    'Regras estruturais (valem sempre):',
    ...STRUCTURAL_RULES.map((rule) => `- ${rule}`),
  ].join('\n\n');

  const blocks = [
    '# Perfil do site',
    ...recipe.requiredSections.map((id) => `## ${SECTION_LABELS[id]}\n${sectionText(profile, id)}`),
  ];
  const extra = extraInstructions?.trim() ?? '';
  if (extra !== '') {
    blocks.push(`# ${EXTRA_INSTRUCTIONS_LABEL}\n${PRECEDENCE_NOTE}\n\n${extra}`);
  }

  return { system, prompt: blocks.join('\n\n') };
}
