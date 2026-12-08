// Executar receita (workspace#184, R1 a R4): valida o pedido pelo contrato, resolve a receita,
// barra seção exigida ausente antes de chamar o LLM e pede a saída no formato da receita (saída
// estruturada do generateText). Devolve a saída com a receita e a versão que a produziram, o
// modelo, o uso e o id da execução. O modelo é o da receita (LLM_RECIPE_MODELS), ou o padrão
// (LLM_MODEL) quando o mapa não a cita.
//
// Dois modos na mesma rota. Geração: a saída da receita, com resumo vazio. Ajuste por
// comentário: recebe a proposta aberta, o comentário e o resumo dos ajustes anteriores, e pede
// ao LLM, numa chamada só, a nova proposta e o resumo atualizado ({ output, summary }). O resumo
// não é gravado à parte: vai e volta pelo contrato, e fica só nas entradas da execução.
//
// Registro (workspace#185, platform#1035): depois de validar o pedido, a rota chama o LLM pelo
// generateLogged (recipes/generate.ts), que abre a execução antes e a fecha em todo caminho; se
// não conseguir abrir, a rota responde internal sem chamar o LLM.
//
// Títulos publicados (workspace#169, platform#1144): a receita que declara `readsPublishedTitles`
// recebe os títulos dos artigos do site de `source.siteId`, lidos do snapshot pelo mesmo leitor
// das etapas (backoffice/published.ts), nos dois modos. Sem `source`, bad_request; leitura que
// falha ou passa do prazo, internal; nos dois casos sem abrir execução e sem chamar o LLM. Receita
// que não declara não lê nada. Os títulos vão só ao pedido do LLM, não às entradas gravadas.
//
// Lote de sugestões (workspace#169, R3; platform#1145): a receita que declara `batch` exige a
// `quantity` (sem ela, bad_request sem abrir execução) e recebe os `existingTopics` no pedido ao
// LLM. A saída pedida traz ao menos a quantidade: menos é saída fora do formato
// (provider_unavailable, execução falha); o excesso é cortado, e a resposta traz exatamente a
// quantidade. Receita que não declara ignora os dois campos.
//
// Uma tentativa só (maxRetries: 0) e prazo abaixo do cliente do Backoffice (90 s), para o
// motor responder provider_unavailable antes de o cliente desistir. A mensagem do provedor e a
// saída inválida do modelo nunca são repassadas, logadas nem gravadas.
import {
  RunInputsSchema,
  RunRecipeRequestSchema,
  RunRecipeResponseSchema,
  type ErrorCode,
  type ProfileSectionId,
  type RunRecipeResponse,
} from '@orakel/generator-contract';
import type { Logger } from 'pino';
import type { ExecutionLog } from '../executions.ts';
import {
  MODEL_UNAVAILABLE_MESSAGE,
  modelOrMissingKey,
  type ModelSet,
  type ProviderKeyMissingError,
  type ResolvedModel,
} from '../llm/model.ts';
import type { ConsultedPage, WebSearch } from '../llm/search.ts';
import type { TokenUsage } from '../pricing.ts';
import { generateLogged, type Logged } from '../recipes/generate.ts';
import { buildAdjustPrompt, buildRecipePrompt } from '../recipes/prompt.ts';
import {
  adjustOutputSchema,
  batchOutputSchema,
  missingSections,
  outputName,
  publishedTitles,
} from '../recipes/recipe.ts';
import { getRecipe } from '../recipes/registry.ts';

export const RUN_RECIPE_PATH = '/v1/run-recipe';

/** Prazo da chamada ao provedor; abaixo dos 90 s do GENERATOR_RUN_TIMEOUT_MS do Backoffice. */
export const RUN_PROVIDER_TIMEOUT_MS = 80_000;

/**
 * Prazo da leitura do publicado, antes do LLM: somado ao do provedor, fica abaixo dos 90 s do
 * cliente do Backoffice.
 */
export const PUBLISHED_READ_TIMEOUT_MS = 8_000;

/**
 * Teto do corpo: seis seções de até 20 000 caracteres, a instrução extra, os temas existentes
 * (até 100 000 caracteres somados) e, no ajuste, a proposta aberta, em UTF-8 (até 4 bytes por
 * caractere).
 */
export const RUN_MAX_BODY_BYTES = 1024 * 1024;

/**
 * O que a rota lê do publicado: só os artigos com tipo e título. O `ReadPublished` do servidor
 * cumpre; a avaliação passa um leitor com títulos fixos, sem Backoffice.
 */
export type ReadPublishedTitles = (
  siteId: string,
  signal?: AbortSignal,
) => Promise<{ readonly contents: readonly { readonly kind: string; readonly title: string }[] }>;

export type RunRecipeOptions = {
  timeoutMs?: number;
  logger?: Logger;
  /** Relógio do início e do fim da execução; os testes o fixam. */
  now?: () => Date;
  /** Leitor do snapshot publicado, para a receita que declara os títulos; os testes o trocam. */
  readPublished?: ReadPublishedTitles;
  publishedTimeoutMs?: number;
  /**
   * Busca da leitura externa (platform#1172): só a avaliação a passa, para a receita que declara
   * `readsWeb`; a rota nunca, e por ela a chamada segue sem ferramenta. Com ela, o resultado
   * traz também as páginas consultadas.
   */
  search?: WebSearch;
};

export type RunRecipeFailure =
  | { ok: false; code: ErrorCode; message: string }
  | {
      ok: false;
      code: 'missing_profile_sections';
      message: string;
      missingSections: ProfileSectionId[];
    };

export type RunRecipeResult =
  | {
      ok: true;
      value: RunRecipeResponse;
      /** Páginas consultadas; só quando a chamada levou a `search`. */
      pages?: ConsultedPage[];
      /** Buscas cobradas pelo provedor; só quando a chamada levou a `search`. */
      searches?: number;
    }
  | RunRecipeFailure;

export async function runRecipe(
  models: ModelSet,
  log: ExecutionLog,
  body: unknown,
  {
    timeoutMs = RUN_PROVIDER_TIMEOUT_MS,
    logger,
    now = () => new Date(),
    readPublished,
    publishedTimeoutMs = PUBLISHED_READ_TIMEOUT_MS,
    search,
  }: RunRecipeOptions = {},
): Promise<RunRecipeResult> {
  const request = RunRecipeRequestSchema.safeParse(body);
  if (!request.success) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'Corpo fora do contrato de executar receita',
    };
  }
  const data = request.data;

  const found = getRecipe(data.recipeId);
  if (!found.ok) {
    return { ok: false, code: 'bad_request', message: `Receita desconhecida: ${found.recipeId}` };
  }
  const { recipe } = found;

  // O contrato aceita a proposta como `unknown`; quem sabe o formato dela é a receita.
  if (data.mode === 'adjust' && !recipe.outputSchema.safeParse(data.currentOutput).success) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'A proposta atual está fora do formato da receita',
    };
  }

  if (recipe.readsPublishedTitles === true && data.source === undefined) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'A receita lê o publicado e o pedido não diz de qual site',
    };
  }

  if (recipe.batch !== undefined && data.quantity === undefined) {
    return {
      ok: false,
      code: 'bad_request',
      message: 'A receita propõe um lote e o pedido não diz a quantidade',
    };
  }

  const missing = missingSections(recipe, data.profile);
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'missing_profile_sections',
      message: 'O perfil não tem as seções exigidas pela receita',
      missingSections: missing,
    };
  }

  // O modelo em vigor, lido agora (platform#1252) e antes de abrir a execução: sem saber qual é,
  // nada é chamado nem registrado. O provedor dele sem chave é outro caso: o modelo é conhecido,
  // e o `generateLogged` registra a execução como falha, sem chamar o provedor (platform#1256).
  let model: ResolvedModel | ProviderKeyMissingError;
  try {
    model = await modelOrMissingKey(models, recipe.id);
  } catch (error) {
    logger?.error({ err: error, recipe: recipe.id }, 'modelo em vigor indisponível');
    return { ok: false, code: 'internal', message: MODEL_UNAVAILABLE_MESSAGE };
  }

  let titles: string[] | undefined;
  if (recipe.readsPublishedTitles === true && data.source !== undefined) {
    const { siteId } = data.source;
    try {
      if (readPublished === undefined) throw new Error('Leitor do publicado não configurado');
      titles = publishedTitles(
        await readPublished(siteId, AbortSignal.timeout(publishedTimeoutMs)),
      );
    } catch (error) {
      logger?.warn({ err: error, siteId, recipe: recipe.id }, 'leitura do publicado falhou');
      return { ok: false, code: 'internal', message: 'Não foi possível ler o publicado do site' };
    }
  }

  const ref = { id: recipe.id, version: recipe.version };
  const { batch } = recipe;
  const quantity = batch === undefined ? undefined : data.quantity;
  const schema = batchOutputSchema(recipe, quantity);
  const fit = (output: unknown): unknown =>
    batch === undefined || quantity === undefined ? output : batch.take(output, quantity);
  const logged: Logged = { log, now, timeoutMs, logger };
  // Entradas como vieram, sem a receita e a origem, que têm coluna própria.
  const opening = { source: data.source, recipe: ref, inputs: RunInputsSchema.parse(data) };
  let produced: {
    runId: string;
    output: unknown;
    summary: string;
    modelId: string;
    usage: TokenUsage;
    pages: ConsultedPage[];
    searches: number;
  };
  const web = search === undefined ? {} : { search };
  if (data.mode === 'adjust') {
    const result = await generateLogged(logged, model, opening, {
      ...buildAdjustPrompt(recipe, { ...data, publishedTitles: titles }),
      schema: adjustOutputSchema({ ...recipe, outputSchema: schema }),
      name: outputName(recipe.id, 'adjust'),
      ref,
      ...web,
    });
    if (!result.ok) return result;
    const { generated } = result;
    const { output, summary } = generated.output;
    produced = {
      runId: result.runId,
      output: fit(output),
      summary,
      modelId: generated.modelId,
      usage: generated.usage,
      pages: generated.pages,
      searches: generated.searches,
    };
  } else {
    const result = await generateLogged(logged, model, opening, {
      ...buildRecipePrompt(
        recipe,
        data.profile,
        data.extraInstructions,
        data.references,
        data.request,
        titles,
        { quantity, existingTopics: data.existingTopics },
      ),
      schema,
      name: outputName(recipe.id, 'generate'),
      ref,
      ...web,
    });
    if (!result.ok) return result;
    const { generated } = result;
    produced = {
      runId: result.runId,
      output: fit(generated.output),
      summary: '',
      modelId: generated.modelId,
      usage: generated.usage,
      pages: generated.pages,
      searches: generated.searches,
    };
  }

  return {
    ok: true,
    value: RunRecipeResponseSchema.parse({
      output: produced.output,
      recipe: ref,
      model: produced.modelId,
      usage: produced.usage,
      summary: produced.summary,
      runId: produced.runId,
    }),
    ...(search === undefined ? {} : { pages: produced.pages, searches: produced.searches }),
  };
}
