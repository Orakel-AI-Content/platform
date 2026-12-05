// Modo `fixture` (workspace#182, R4): o modelo simulado do AI SDK no lugar do provedor, sem
// rede e determinístico. Mesmo molde do fixture do Backoffice, copiado porque um app não
// importa o outro.
//
// Pedido de texto (chamada de teste): devolve fixtureText do prompt. Pedido de saída
// estruturada (executar receita): a rota nomeia a saída com o id da receita, e o fixture
// devolve a saída fixa dela em FIXTURE_RECIPE_OUTPUTS, já no formato da receita. No ajuste por
// comentário, o nome leva o sufixo do ajuste, e a resposta é a mesma saída com um resumo fixo.
import {
  BRIEF_SUGGESTIONS_RECIPE_ID,
  CORRECT_RECIPE_ID,
  EXAMPLE_RECIPE_ID,
  SUGGESTIONS_MAX_COUNT,
  type BriefSuggestionsRecipeOutput,
  REFERENCE_TEST_RECIPE_ID,
  RESEARCH_RECIPE_ID,
  SITE_PROFILE_RECIPE_ID,
  type ExampleRecipeOutput,
  type ReferenceTestRecipeOutput,
  type ResearchRecipeOutput,
  type SiteProfileRecipeOutput,
  WRITE_RECIPE_ID,
} from '@orakel/generator-contract';
import { MockLanguageModelV4 } from 'ai/test';
import type { ArticleCorrectOutput } from '../recipes/article-correct.ts';
import type { ArticleWriteOutput } from '../recipes/article-write.ts';
import { ADJUST_OUTPUT_SUFFIX, type AdjustOutput } from '../recipes/recipe.ts';
import { FIXTURE_PAGE } from './search.ts';

/** Tokens fixos de cada chamada do fixture, para o uso ser reproduzível nos testes. */
export const FIXTURE_USAGE = { inputTokens: 10, outputTokens: 20 } as const;

type CallOptions = Parameters<MockLanguageModelV4['doGenerate']>[0];
type Prompt = CallOptions['prompt'];

/**
 * Saída fixa de cada receita, válida pelo schema de saída dela. Receita nova sem entrada aqui
 * quebra o teste do fixture, que percorre RECIPES.
 */
export const FIXTURE_RECIPE_OUTPUTS: Readonly<Record<string, unknown>> = {
  [EXAMPLE_RECIPE_ID]: {
    text: 'Texto de teste do modo fixture: um site de exemplo para quem chega pela primeira vez.',
  } satisfies ExampleRecipeOutput,
  [REFERENCE_TEST_RECIPE_ID]: {
    text: 'Texto de teste do modo fixture: um site apresentado com material de consulta.',
  } satisfies ReferenceTestRecipeOutput,
  [SITE_PROFILE_RECIPE_ID]: {
    theme_audience: 'Tema e público de teste do modo fixture.',
    editorial_style: 'Linha editorial de teste do modo fixture.',
    seo: 'SEO de teste do modo fixture.',
    monetization: 'Monetização de teste do modo fixture.',
    visual_style: 'Estilo visual de teste do modo fixture.',
  } satisfies SiteProfileRecipeOutput,
  // O lote máximo: a rota corta para a quantidade pedida, e o fixture acerta qualquer uma.
  [BRIEF_SUGGESTIONS_RECIPE_ID]: {
    topics: Array.from(
      { length: SUGGESTIONS_MAX_COUNT },
      (_, index) => `Tema de teste ${String(index + 1)} do modo fixture`,
    ),
  } satisfies BriefSuggestionsRecipeOutput,
  [RESEARCH_RECIPE_ID]: {
    angle: 'Ângulo de teste do modo fixture.',
    sections: [
      {
        heading: 'Seção de teste do modo fixture',
        points: ['Argumento de teste do modo fixture.'],
      },
    ],
  } satisfies ResearchRecipeOutput,
  // Só blocos de texto, para servir a todo pedido que permita `text`, e o único link para a
  // página fixa da busca `fixture`, a fonte que a pesquisa em fixture grava.
  [WRITE_RECIPE_ID]: {
    title: 'Título de teste do modo fixture',
    description: 'Descrição de teste do modo fixture.',
    blocks: [
      {
        type: 'text',
        content: [
          {
            type: 'heading',
            level: 2,
            children: [{ type: 'text', text: 'Seção de teste do modo fixture' }],
          },
          {
            type: 'paragraph',
            children: [
              { type: 'text', text: 'Parágrafo de teste do modo fixture, com ' },
              {
                type: 'link',
                href: FIXTURE_PAGE.url,
                children: [{ type: 'text', text: 'a página consultada' }],
              },
              { type: 'text', text: '.' },
            ],
          },
        ],
      },
    ],
  } satisfies ArticleWriteOutput,
  // Só o bloco 1, de texto e sem link: corrige o primeiro bloco da versão devolvida, que precisa
  // ser de texto; os demais blocos escritos são removidos e os não escritos (imagens) voltam.
  [CORRECT_RECIPE_ID]: {
    title: 'Título corrigido de teste do modo fixture',
    description: 'Descrição corrigida de teste do modo fixture.',
    blocks: [
      {
        n: 1,
        type: 'text',
        content: [
          {
            type: 'paragraph',
            children: [{ type: 'text', text: 'Parágrafo corrigido de teste do modo fixture.' }],
          },
        ],
      },
    ],
  } satisfies ArticleCorrectOutput,
};

/** Resumo fixo que o fixture devolve em todo ajuste. */
export const FIXTURE_ADJUST_SUMMARY = 'Resumo de teste do modo fixture: proposta ajustada.';

function userText(prompt: Prompt): string {
  return prompt
    .flatMap((message) => (message.role === 'user' ? message.content : []))
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n');
}

/** O texto que o fixture devolve para um pedido. */
export function fixtureText(prompt: string): string {
  return `Resposta de teste do modo fixture para: ${prompt}`;
}

/** A saída da receita nomeada: a fixa dela, ou, no ajuste, a fixa com o resumo fixo. */
function recipeOutput(name: string): unknown {
  const adjust = name.endsWith(ADJUST_OUTPUT_SUFFIX);
  const recipeId = adjust ? name.slice(0, -ADJUST_OUTPUT_SUFFIX.length) : name;
  const output = FIXTURE_RECIPE_OUTPUTS[recipeId];
  if (output === undefined) {
    throw new Error(`Fixture sem saída para a receita ${name === '' ? '(sem nome)' : name}`);
  }
  return adjust ? ({ output, summary: FIXTURE_ADJUST_SUMMARY } satisfies AdjustOutput) : output;
}

/** O texto da resposta: a saída da receita nomeada, em JSON, ou o eco do prompt. */
function responseText({ prompt, responseFormat }: CallOptions): string {
  if (responseFormat?.type === 'json') {
    return JSON.stringify(recipeOutput(responseFormat.name ?? ''));
  }
  return fixtureText(userText(prompt));
}

export function fixtureModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'fixture',
    modelId: 'fixture',
    doGenerate: (options) =>
      Promise.resolve({
        content: [{ type: 'text', text: responseText(options) }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: {
            total: FIXTURE_USAGE.inputTokens,
            noCache: FIXTURE_USAGE.inputTokens,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: {
            total: FIXTURE_USAGE.outputTokens,
            text: FIXTURE_USAGE.outputTokens,
            reasoning: undefined,
          },
        },
        warnings: [],
      }),
  });
}
