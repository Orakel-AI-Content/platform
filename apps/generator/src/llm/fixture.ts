// Modo `fixture` (workspace#182, R4): o modelo simulado do AI SDK no lugar do provedor, sem
// rede e determinístico. Mesmo molde do fixture do Backoffice, copiado porque um app não
// importa o outro.
//
// Pedido de texto (chamada de teste): devolve fixtureText do prompt. Pedido de saída
// estruturada (executar receita): a rota nomeia a saída com o id da receita, e o fixture
// devolve a saída fixa dela em FIXTURE_RECIPE_OUTPUTS, já no formato da receita. No ajuste por
// comentário, o nome leva o sufixo do ajuste, e a resposta é a mesma saída com um resumo fixo.
// Na receita de SEO, a etapa estreita os ids às taxonomias do site: o fixture escolhe o primeiro
// id do enum de cada lista no schema recebido (no molde do fixture da geração antiga do
// Backoffice), e a lista sem enum fica vazia, para a saída valer em qualquer site. No plano de
// imagens, a etapa estreita o máximo de imagens do corpo: o fixture corta a lista fixa no
// `maxItems` do schema recebido, para a saída valer com qualquer máximo, inclusive 0.
import {
  ASSESS_RECIPE_ID,
  BRIEF_SUGGESTIONS_RECIPE_ID,
  CORRECT_RECIPE_ID,
  EXAMPLE_RECIPE_ID,
  IMAGE_PLAN_RECIPE_ID,
  type ImagePlanRecipeOutput,
  SUGGESTIONS_MAX_COUNT,
  type ArticleAssessment,
  type BriefSuggestionsRecipeOutput,
  REFERENCE_TEST_RECIPE_ID,
  RESEARCH_RECIPE_ID,
  SEO_RECIPE_ID,
  SITE_PROFILE_RECIPE_ID,
  type ExampleRecipeOutput,
  type ReferenceTestRecipeOutput,
  type ResearchRecipeOutput,
  type SeoRecipeOutput,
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
    urls: [FIXTURE_PAGE.url],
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
  // Ids do schema base; com o schema estreitado da etapa, valem os primeiros ids do site.
  [SEO_RECIPE_ID]: {
    title: 'Título de SEO de teste do modo fixture',
    description: 'Descrição de SEO de teste do modo fixture.',
    categoryIds: [1],
    tagIds: [],
    suggestions: [{ kind: 'tag', name: 'Tag sugerida de teste do modo fixture' }],
  } satisfies SeoRecipeOutput,
  // A capa e uma imagem depois do bloco 1, que toda escrita em fixture tem.
  [IMAGE_PLAN_RECIPE_ID]: {
    cover: {
      prompt: 'Capa de teste do modo fixture.',
      alt: 'Texto alternativo da capa de teste do modo fixture',
    },
    bodyImages: [
      {
        prompt: 'Imagem do corpo de teste do modo fixture.',
        alt: 'Texto alternativo da imagem do corpo de teste do modo fixture',
        afterBlock: 1,
      },
    ],
  } satisfies ImagePlanRecipeOutput,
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
  // Nota 4, sem sinal de manipulação: o artigo em fixture segue o caminho comum da revisão. Os
  // trechos são do artigo fixo da escrita.
  [ASSESS_RECIPE_ID]: {
    score: 4,
    criteria: {
      estrutura_blocos: 'Estrutura de teste do modo fixture.',
      tamanho: 'Tamanho de teste do modo fixture.',
      valor_original: 'Valor original de teste do modo fixture.',
      trechos_repetidos: 'Trechos repetidos de teste do modo fixture.',
      links_internos: 'Links internos de teste do modo fixture.',
    },
    opinion: {
      valor_original: {
        verdict: 'atende',
        justification: 'Justificativa de teste do modo fixture.',
        excerpts: ['Parágrafo de teste do modo fixture'],
      },
      politicas_anuncios_afiliados: {
        verdict: 'atende',
        justification: 'Justificativa de teste do modo fixture.',
        excerpts: ['Parágrafo de teste do modo fixture'],
      },
      linha_editorial: {
        verdict: 'atende',
        justification: 'Justificativa de teste do modo fixture.',
        excerpts: ['Seção de teste do modo fixture'],
      },
    },
    manipulationSignals: [],
  } satisfies ArticleAssessment,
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

/**
 * Os valores fechados dos itens da lista `key` do schema enviado (`enum`, ou `const` quando há
 * um só); `undefined` sem nenhum dos dois.
 */
function schemaIdEnum(schema: unknown, key: string): unknown[] | undefined {
  const properties = (schema as { properties?: Record<string, unknown> } | undefined)?.properties;
  const items = (properties?.[key] as { items?: { enum?: unknown; const?: unknown } } | undefined)
    ?.items;
  if (Array.isArray(items?.enum)) return items.enum as unknown[];
  return items !== undefined && 'const' in items ? [items.const] : undefined;
}

/**
 * A saída de SEO para o schema enviado: com enum de ids (o schema da etapa), o primeiro de cada
 * lista, ou nenhum quando o enum de tags não existe; sem enum de categorias, a saída fixa.
 */
function seoOutput(schema: unknown): unknown {
  const fixed = FIXTURE_RECIPE_OUTPUTS[SEO_RECIPE_ID] as SeoRecipeOutput;
  const categories = schemaIdEnum(schema, 'categoryIds');
  if (categories === undefined) return fixed;
  const tags = schemaIdEnum(schema, 'tagIds') ?? [];
  return { ...fixed, categoryIds: categories.slice(0, 1), tagIds: tags.slice(0, 1) };
}

/**
 * A saída do plano de imagens para o schema enviado: a fixa, com as imagens do corpo cortadas no
 * `maxItems` da lista, quando o schema o tem.
 */
function imagePlanOutput(schema: unknown): unknown {
  const fixed = FIXTURE_RECIPE_OUTPUTS[IMAGE_PLAN_RECIPE_ID] as ImagePlanRecipeOutput;
  const properties = (schema as { properties?: Record<string, unknown> } | undefined)?.properties;
  const max = (properties?.bodyImages as { maxItems?: unknown } | undefined)?.maxItems;
  return typeof max === 'number' ? { ...fixed, bodyImages: fixed.bodyImages.slice(0, max) } : fixed;
}

/** A saída da receita nomeada: a fixa dela, ou, no ajuste, a fixa com o resumo fixo. */
function recipeOutput(name: string, schema?: unknown): unknown {
  const adjust = name.endsWith(ADJUST_OUTPUT_SUFFIX);
  const recipeId = adjust ? name.slice(0, -ADJUST_OUTPUT_SUFFIX.length) : name;
  const output = adjust
    ? FIXTURE_RECIPE_OUTPUTS[recipeId]
    : recipeId === SEO_RECIPE_ID
      ? seoOutput(schema)
      : recipeId === IMAGE_PLAN_RECIPE_ID
        ? imagePlanOutput(schema)
        : FIXTURE_RECIPE_OUTPUTS[recipeId];
  if (output === undefined) {
    throw new Error(`Fixture sem saída para a receita ${name === '' ? '(sem nome)' : name}`);
  }
  return adjust ? ({ output, summary: FIXTURE_ADJUST_SUMMARY } satisfies AdjustOutput) : output;
}

/** O texto da resposta: a saída da receita nomeada, em JSON, ou o eco do prompt. */
function responseText({ prompt, responseFormat }: CallOptions): string {
  if (responseFormat?.type === 'json') {
    return JSON.stringify(recipeOutput(responseFormat.name ?? '', responseFormat.schema));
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
