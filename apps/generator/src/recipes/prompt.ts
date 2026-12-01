// Montagem do pedido ao LLM a partir da receita, do perfil e da instrução extra do site.
// Função pura, sem rede e sem modelo: devolve { system, prompt } no formato do generateText, e
// quem chama o LLM é a rota (#1023).
//
// Precedência (refinamento da workspace#184): a receita manda no estrutural (formato da saída,
// uso dos fatos, segurança), que vai no `system`; a instrução extra manda no resto (tom,
// estilo, ênfase, conteúdo) e vai no `prompt`, num bloco rotulado próprio com a regra escrita.
//
// Ajuste por comentário (R4): o mesmo pedido da geração, com a mesma precedência, mais a
// proposta aberta, o resumo dos ajustes anteriores (que o modelo deve preservar) e o comentário.
import { SUMMARY_MAX_LENGTH, type Profile } from '@orakel/generator-contract';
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

export const CURRENT_OUTPUT_LABEL = 'Proposta atual';
export const SUMMARY_LABEL = 'Resumo dos ajustes anteriores';
export const COMMENT_LABEL = 'Comentário de quem revisa';
export const ADJUST_ANSWER_LABEL = 'Como responder';

/** Instrução que acompanha o resumo: um ajuste novo não desfaz os anteriores. */
export const PRESERVE_SUMMARY_NOTE =
  'Preserve tudo o que este resumo registra: um ajuste novo não desfaz os anteriores, a não ser que o comentário peça isso de forma explícita.';

export const NO_PREVIOUS_ADJUSTMENTS = 'Nenhum ajuste anterior.';

/** O que o modelo devolve no ajuste, campo a campo da saída { output, summary }. */
export const ADJUST_ANSWER_RULES = [
  '`output`: a proposta atual com o comentário aplicado, no formato de saída da receita, mantendo o que o comentário não pede para mudar.',
  `\`summary\`: o resumo atualizado, juntando o resumo anterior e este ajuste. Guarde só o que um próximo ajuste precisa respeitar (decisões e mudanças feitas), não a conversa, em até ${String(SUMMARY_MAX_LENGTH)} caracteres.`,
] as const;

export type AdjustInputs = {
  profile: Profile;
  extraInstructions?: string | undefined;
  currentOutput: unknown;
  comment: string;
  summary: string;
};

export function buildAdjustPrompt(recipe: Recipe, inputs: AdjustInputs): RecipePrompt {
  const base = buildRecipePrompt(recipe, inputs.profile, inputs.extraInstructions);
  const summary = inputs.summary.trim();
  const blocks = [
    base.prompt,
    `# ${CURRENT_OUTPUT_LABEL}\n${JSON.stringify(inputs.currentOutput, null, 2)}`,
    `# ${SUMMARY_LABEL}\n${PRESERVE_SUMMARY_NOTE}\n\n${summary === '' ? NO_PREVIOUS_ADJUSTMENTS : summary}`,
    `# ${COMMENT_LABEL}\n${inputs.comment.trim()}`,
    `# ${ADJUST_ANSWER_LABEL}\n${ADJUST_ANSWER_RULES.map((rule) => `- ${rule}`).join('\n')}`,
  ];
  return { system: base.system, prompt: blocks.join('\n\n') };
}
