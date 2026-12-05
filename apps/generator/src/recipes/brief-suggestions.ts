// Receita de sugestões de pauta (workspace#169, R3; platform#1145): a partir do perfil, propõe um
// lote de temas de pauta, na quantidade pedida, sem repetir os artigos já publicados (lidos pelo
// motor) nem as pautas que o site já tem (mandadas pelo Backoffice). A orientação de quem opera o
// site chega pelo pedido livre. A saída é só o tema: autor, categoria e data ficam com a pessoa.
import {
  BRIEF_SUGGESTIONS_RECIPE_ID,
  BriefSuggestionsRecipeOutputSchema,
  type BriefSuggestionsRecipeOutput,
} from '@orakel/generator-contract';
import {
  EXISTING_TOPICS_LABEL,
  PUBLISHED_TITLES_LABEL,
  QUANTITY_LABEL,
  REQUEST_LABEL,
} from './prompt.ts';
import type { Recipe } from './recipe.ts';

export const briefSuggestionsRecipe: Recipe<BriefSuggestionsRecipeOutput> = {
  id: BRIEF_SUGGESTIONS_RECIPE_ID,
  version: 1,
  requiredSections: ['theme_audience', 'seo'],
  outputSchema: BriefSuggestionsRecipeOutputSchema,
  readsPublishedTitles: true,
  batch: {
    count: (output) => output.topics.length,
    take: (output, quantity) => ({ topics: output.topics.slice(0, quantity) }),
  },
  instructions: [
    'Proponha temas de pauta para os próximos artigos de um site, a partir do perfil dele.',
    `Devolva em \`topics\` exatamente a quantidade pedida em "${QUANTITY_LABEL}", um tema por item.`,
    'Cada tema é uma frase curta que diz do que o artigo vai tratar, específica o bastante para virar um artigo só, como um título de trabalho.',
    'Os temas seguem o tema e o público do perfil e os assuntos e termos de busca da seção de SEO.',
    `Não repita nem reformule assunto de artigo em "${PUBLISHED_TITLES_LABEL}" nem de pauta em "${EXISTING_TOPICS_LABEL}": um tema que trataria do mesmo assunto com outras palavras também é repetição.`,
    'Não repita assunto dentro do próprio lote: cada tema trata de um assunto diferente.',
    `Quando houver "${REQUEST_LABEL}", ele orienta o recorte do lote (assunto, formato, época): siga-o sem sair do tema do site.`,
    'Devolva só o tema: sem autor, categoria, data, resumo, numeração nem explicação.',
    'Escreva em português do Brasil.',
  ].join('\n'),
};
