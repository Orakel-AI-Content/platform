// Receita do perfil do site (workspace#165, R2 e R3; platform#1109): a partir da descrição curta
// de quem opera o site, que chega como pedido livre, propõe de uma vez as cinco seções que a IA
// pode escrever. Não exige seção nenhuma: o perfil pode estar vazio. A ficha de fatos nunca é
// proposta (o schema de saída do contrato a recusa), e a tela aplica só as seções marcadas.
import {
  SITE_PROFILE_RECIPE_ID,
  SiteProfileRecipeOutputSchema,
  type SiteProfileRecipeOutput,
} from '@orakel/generator-contract';
import type { Recipe } from './recipe.ts';

export const siteProfileRecipe: Recipe<SiteProfileRecipeOutput> = {
  id: SITE_PROFILE_RECIPE_ID,
  version: 1,
  requiredSections: [],
  outputSchema: SiteProfileRecipeOutputSchema,
  instructions: [
    'Proponha o perfil editorial de um site a partir do pedido de quem opera o site, que descreve a ideia em poucas linhas.',
    'Devolva as cinco seções, todas preenchidas, cada uma em texto corrido ou tópicos curtos:',
    '- `theme_audience` (Tema e público): do que o site trata, o que fica de fora e para quem ele é.',
    '- `editorial_style` (Linha editorial e estilo): tom, pessoa do discurso, vocabulário e o que evitar.',
    '- `seo` (SEO): assuntos e termos que o público busca, e a intenção de busca de cada grupo.',
    '- `monetization` (Monetização): formas de monetizar coerentes com o tema e o público, e limites para não prejudicar a leitura.',
    '- `visual_style` (Estilo visual): a sensação que o site passa, paleta, tipografia e tipo de imagem.',
    'O pedido é o ponto de partida: siga o que ele diz e complete o que ele não diz com escolhas coerentes com ele.',
    'Não proponha a ficha de fatos nem nada dela: responsável pelo site, contato e serviços usados são fatos que só quem opera o site informa.',
    'Não invente dado de responsável, empresa, contato (e-mail, telefone, endereço, rede social) nem serviço, plataforma ou parceiro usado pelo site; quando uma seção depender disso, descreva o tipo, sem nome.',
    'Prefira de 3 a 8 linhas por seção.',
    'Escreva em português do Brasil.',
  ].join('\n'),
};
