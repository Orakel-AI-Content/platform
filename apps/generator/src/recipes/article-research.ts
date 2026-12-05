// Receita de pesquisa do artigo (workspace#171, R1 e R2; platform#1172): a primeira etapa do
// pipeline `article`. Com a pauta (no bloco do pedido), o perfil, os anexos (no material de
// consulta) e as páginas que lê na web, devolve um roteiro sem prosa final: o ângulo e as seções,
// cada uma com seus argumentos. Lê a web (`readsWeb`) e usa como fato o que consultou
// (`factsFromSources`). As fontes não vêm da saída: são as páginas que as ferramentas devolveram.
// Anexo que é link vai no material como os demais; a instrução manda lê-lo.
import {
  RESEARCH_RECIPE_ID,
  ResearchRecipeOutputSchema,
  type ResearchRecipeOutput,
} from '@orakel/generator-contract';
import { REFERENCES_LABEL, REQUEST_LABEL } from './prompt.ts';
import type { Recipe } from './recipe.ts';

export const articleResearchRecipe: Recipe<ResearchRecipeOutput> = {
  id: RESEARCH_RECIPE_ID,
  version: 1,
  requiredSections: ['theme_audience', 'editorial_style'],
  outputSchema: ResearchRecipeOutputSchema,
  factsFromSources: true,
  readsWeb: true,
  instructions: [
    `Pesquise na web o assunto da pauta em "${REQUEST_LABEL}" e monte o roteiro de um artigo do site sobre ela.`,
    'Busque fontes confiáveis e atuais e leia as páginas que for usar; não monte o roteiro só com o que já sabe.',
    `Quando houver "${REFERENCES_LABEL}", os anexos direcionam a pesquisa e os argumentos: considere o que eles trazem e, se um anexo for um endereço de página (http ou https), leia essa página.`,
    'Em `angle`, diga em uma ou duas frases o recorte do artigo: o que ele explica ou defende, para o público do perfil.',
    'Em `sections`, proponha as seções na ordem do artigo: `heading` é o assunto da seção, e `points` são os argumentos, dados e exemplos que ela vai cobrir, um por item, cada um apoiado no que você leu.',
    'Não escreva o artigo: sem introdução, conclusão ou parágrafos prontos, só o roteiro.',
    'Não cite endereços nem nomes de páginas no roteiro: as fontes são registradas à parte.',
    'Siga o tema e o público e a linha editorial do perfil. Escreva em português do Brasil.',
  ].join('\n'),
};
