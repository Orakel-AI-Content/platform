// Avaliação de receita (workspace#184, R6): roda os casos de uma receita com o modelo real e
// grava o resultado em evals/<receita>/result.json, versionado, para a comparação com a rodada
// anterior aparecer no diff do PR que muda a receita. Roda à mão, com a chave de quem roda; fica
// fora do pnpm test e do CI. A nota é de quem revisa: não há juiz nem nota automática.
//
// Cada passo passa pelo runRecipe em processo (a mesma validação e o mesmo pedido da rota), sem
// HTTP, token nem banco. O modelo é o da receita, como na rota (LLM_RECIPE_MODELS, senão
// LLM_MODEL), com a chave do provedor dele (LLM_API_KEY ou OPENAI_API_KEY), e `fixture` é recusado. Os ajustes de um caso são encadeados como a tela faz: cada
// um leva a proposta e o resumo devolvidos pelo passo anterior.
//
// Resultado em ordem fixa e sem carimbo de hora (o git log diz quando): duas rodadas com as
// mesmas saídas gravam o mesmo arquivo. A chave não vai para o resultado nem para o log, que só
// leva nomes, códigos e mensagens do contrato (sem a mensagem do provedor).
//
// Receita que lê a web (platform#1172): o caso roda com a busca do provedor do modelo, como a
// etapa do pipeline, e cada passo grava também as páginas consultadas (endereço e título), para
// quem revisa conferir de onde o roteiro saiu, e as buscas que o provedor cobrou (`searches`),
// para conferir o teto por chamada. As buscas são cobradas de quem roda.
//
// Receita que lê o publicado (platform#1145): a avaliação não fala com o Backoffice. O caso
// declara os títulos publicados (`publishedTitles`, vazio quando ausente), servidos por um leitor
// fixo, com uma origem fixa só para a rota aceitar o pedido. Quantidade e temas existentes vão
// como no pedido de executar receita.
//
//   pnpm eval <receita>   0 ok · 1 ambiente ou casos inválidos, ou passo com falha · 2 uso
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  BRIEF_MAX_LENGTH,
  COMMENT_MAX_LENGTH,
  EXISTING_TOPICS_MAX_COUNT,
  EXTRA_INSTRUCTIONS_MAX_LENGTH,
  ProfileSchema,
  REFERENCE_MAX_LENGTH,
  REFERENCES_MAX_COUNT,
  REQUEST_MAX_LENGTH,
  SUGGESTIONS_MAX_COUNT,
  SUGGESTIONS_MIN_COUNT,
  type Profile,
  type ProfileSectionId,
  type RecipeRef,
  type Usage,
} from '@orakel/generator-contract';
import { z } from 'zod';
import { EvalEnvSchema } from '../env.ts';
import type { ExecutionLog } from '../executions.ts';
import {
  PROVIDER_KEY_VARIABLES,
  ProviderKeyMissingError,
  resolveModel,
  singleModel,
  type ResolvedModel,
} from '../llm/model.ts';
import { searchFor, type ConsultedPage } from '../llm/search.ts';
import type { Recipe } from '../recipes/recipe.ts';
import { getRecipe, RECIPES } from '../recipes/registry.ts';
import { runRecipe, type ReadPublishedTitles, type RunRecipeResult } from '../routes/run-recipe.ts';

export const EXIT_OK = 0;
export const EXIT_INVALID = 1;
export const EXIT_USAGE = 2;

/** Pasta dos casos e dos resultados, uma subpasta por receita. */
export const EVALS_DIR = path.join(import.meta.dirname, '..', '..', 'evals');
export const CASES_FILE = 'cases.json';
export const RESULT_FILE = 'result.json';

/** Um caso: a geração e, opcionalmente, ajustes por comentário em sequência. */
export const EvalCaseSchema = z.strictObject({
  /** Identifica o caso no resultado e no log. */
  name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use letras minúsculas, dígitos e hífen'),
  /** O que quem revisa confere na saída; a comparação é humana. */
  check: z.string().trim().min(1),
  profile: ProfileSchema,
  extraInstructions: z.string().trim().min(1).max(EXTRA_INSTRUCTIONS_MAX_LENGTH).optional(),
  /** Material de consulta (página lida, anexo), como no pedido de executar receita. */
  references: z
    .array(z.string().trim().min(1).max(REFERENCE_MAX_LENGTH))
    .min(1)
    .max(REFERENCES_MAX_COUNT)
    .optional(),
  /** Pedido livre (a descrição curta, na receita do perfil), como no pedido de executar receita. */
  request: z.string().trim().min(1).max(REQUEST_MAX_LENGTH).optional(),
  /** Quantidade do lote, na receita que propõe um lote. */
  quantity: z.number().int().min(SUGGESTIONS_MIN_COUNT).max(SUGGESTIONS_MAX_COUNT).optional(),
  /** Temas existentes que o lote não repete, como os manda o Backoffice. */
  existingTopics: z
    .array(z.string().trim().min(1).max(BRIEF_MAX_LENGTH))
    .min(1)
    .max(EXISTING_TOPICS_MAX_COUNT)
    .optional(),
  /** Títulos publicados que o leitor fixo serve à receita que lê o publicado. */
  publishedTitles: z.array(z.string().trim().min(1)).min(1).optional(),
  /** Comentários de ajuste, aplicados em ordem sobre a proposta anterior. */
  adjustments: z.array(z.string().trim().min(1).max(COMMENT_MAX_LENGTH)).default([]),
});
export type EvalCase = z.infer<typeof EvalCaseSchema>;

export const EvalCasesSchema = z
  .strictObject({ cases: z.array(EvalCaseSchema).min(1) })
  .refine(({ cases }) => new Set(cases.map((c) => c.name)).size === cases.length, {
    message: 'Há nome de caso repetido',
    path: ['cases'],
  });
export type EvalCases = z.infer<typeof EvalCasesSchema>;

type StepError = {
  code: string;
  message: string;
  missingSections?: ProfileSectionId[];
};

/** Um passo do caso: a geração (sem `comment`) ou um ajuste, com a saída ou o erro. */
export type EvalStep =
  | {
      comment?: string;
      output: unknown;
      summary: string;
      recipe: RecipeRef;
      model: string;
      usage: Usage;
      /** Páginas consultadas, só na receita que lê a web. */
      pages?: ConsultedPage[];
      /** Buscas cobradas pelo provedor, só na receita que lê a web. */
      searches?: number;
    }
  | { comment?: string; error: StepError };

export type EvalCaseResult = {
  name: string;
  check: string;
  input: {
    profile: Profile;
    extraInstructions?: string;
    references?: string[];
    request?: string;
    quantity?: number;
    existingTopics?: string[];
    publishedTitles?: string[];
  };
  steps: EvalStep[];
};

export type EvalResult = { recipe: RecipeRef; cases: EvalCaseResult[] };

export type EvalModelResult = { ok: true; model: ResolvedModel } | { ok: false; message: string };

/**
 * O modelo real da receita, pela mesma regra da rota. Recusa `fixture` e chave ausente; as
 * mensagens citam a variável, nunca o valor.
 */
export function resolveEvalModel(
  source: Record<string, string | undefined>,
  recipeId: string,
): EvalModelResult {
  const parsed = EvalEnvSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    return { ok: false, message: `Variáveis inválidas — ${problems}` };
  }
  const env = parsed.data;
  const fromMap = env.LLM_RECIPE_MODELS[recipeId];
  const id = fromMap ?? env.LLM_MODEL;
  if (id === 'fixture') {
    const variable = fromMap === undefined ? 'LLM_MODEL' : 'LLM_RECIPE_MODELS';
    return {
      ok: false,
      message: `${variable} usa fixture para a receita ${recipeId}; a avaliação só roda com o modelo real (anthropic:<modelo>, openai:<modelo> ou openrouter:<fornecedor>/<modelo>)`,
    };
  }
  // A chave é a do provedor do modelo: sem ela, a recusa cita a variável dele.
  try {
    const keys = {
      anthropic: env.LLM_API_KEY,
      openai: env.OPENAI_API_KEY,
      openrouter: env.OPENROUTER_API_KEY,
    };
    return { ok: true, model: resolveModel(id, keys) };
  } catch (error) {
    if (!(error instanceof ProviderKeyMissingError)) throw error;
    const variable = PROVIDER_KEY_VARIABLES[error.provider];
    return { ok: false, message: `Defina ${variable}: a avaliação roda com o modelo real (${id})` };
  }
}

function toStep(comment: string | undefined, result: RunRecipeResult): EvalStep {
  const head = comment === undefined ? {} : { comment };
  if (result.ok) {
    const { output, summary, recipe, model, usage } = result.value;
    const step = { ...head, output, summary, recipe, model, usage };
    if (result.pages === undefined) return step;
    return result.searches === undefined
      ? { ...step, pages: result.pages }
      : { ...step, pages: result.pages, searches: result.searches };
  }
  const error: StepError = { code: result.code, message: result.message };
  if ('missingSections' in result) error.missingSections = result.missingSections;
  return { ...head, error };
}

/**
 * A avaliação não registra execução (não há banco): o registro aceita abrir e fechar e descarta
 * tudo. O `runId` que ele devolve não entra no resultado (`toStep` não o copia).
 */
const discardExecutions: ExecutionLog = {
  open: () => Promise.resolve('eval'),
  close: () => Promise.resolve(),
};

/** Origem fixa da avaliação: a rota exige uma para a receita que lê o publicado. */
export const EVAL_SITE_ID = 'eval';

/** Leitor do publicado que serve só os títulos do caso, como artigos. */
function fixedTitles(titles: readonly string[]): ReadPublishedTitles {
  return () => Promise.resolve({ contents: titles.map((title) => ({ kind: 'article', title })) });
}

export type RunCasesOptions = {
  timeoutMs?: number;
  log?: (line: string) => void;
};

/** Roda os casos em sequência; um passo com falha encerra o caso, e a falha fica no resultado. */
export async function runCases(
  model: ResolvedModel,
  recipe: Recipe,
  { cases }: EvalCases,
  { timeoutMs, log = () => undefined }: RunCasesOptions = {},
): Promise<EvalResult> {
  const models = singleModel(model);
  // PROVISÓRIO (platform#1259; sai na platform#1264): sem busca do provedor, a receita que lê a
  // web rodaria sem ferramentas, como a etapa da produção. Todo provedor tem busca hoje.
  const search = recipe.readsWeb === true ? searchFor(model.provider) : undefined;
  const web = search === undefined ? {} : { search };
  const results: EvalCaseResult[] = [];
  for (const evalCase of cases) {
    const options = {
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      readPublished: fixedTitles(evalCase.publishedTitles ?? []),
      ...web,
    };
    // O que vai no pedido, como na rota; os títulos vão só ao leitor e à entrada gravada.
    const asked: Omit<EvalCaseResult['input'], 'publishedTitles'> = { profile: evalCase.profile };
    if (evalCase.extraInstructions !== undefined) {
      asked.extraInstructions = evalCase.extraInstructions;
    }
    if (evalCase.references !== undefined) asked.references = evalCase.references;
    if (evalCase.request !== undefined) asked.request = evalCase.request;
    if (evalCase.quantity !== undefined) asked.quantity = evalCase.quantity;
    if (evalCase.existingTopics !== undefined) asked.existingTopics = evalCase.existingTopics;
    const input: EvalCaseResult['input'] =
      evalCase.publishedTitles === undefined
        ? asked
        : { ...asked, publishedTitles: evalCase.publishedTitles };
    const base = {
      recipeId: recipe.id,
      ...asked,
      ...(recipe.readsPublishedTitles === true ? { source: { siteId: EVAL_SITE_ID } } : {}),
    };
    let previous = await runRecipe(
      models,
      discardExecutions,
      { mode: 'generate', ...base },
      options,
    );
    const steps = [toStep(undefined, previous)];
    for (const comment of evalCase.adjustments) {
      if (!previous.ok) break;
      previous = await runRecipe(
        models,
        discardExecutions,
        {
          mode: 'adjust',
          ...base,
          currentOutput: previous.value.output,
          comment,
          summary: previous.value.summary,
        },
        options,
      );
      steps.push(toStep(comment, previous));
    }
    const failed = steps.find((step) => 'error' in step);
    log(
      failed !== undefined && 'error' in failed
        ? `${evalCase.name}: falhou no passo ${String(steps.length)} de ${String(evalCase.adjustments.length + 1)} — ${failed.error.code}: ${failed.error.message}`
        : `${evalCase.name}: ok (${String(steps.length)} ${steps.length === 1 ? 'passo' : 'passos'})`,
    );
    results.push({ name: evalCase.name, check: evalCase.check, input, steps });
  }
  return { recipe: { id: recipe.id, version: recipe.version }, cases: results };
}

/** O arquivo de resultado: JSON indentado, na ordem em que o resultado foi montado. */
export function formatResult(result: EvalResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}

export function hasFailure(result: EvalResult): boolean {
  return result.cases.some((evalCase) => evalCase.steps.some((step) => 'error' in step));
}

export type EvaluateOptions = {
  recipeId: string | undefined;
  env: Record<string, string | undefined>;
  dir?: string;
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** Troca a resolução do modelo nos testes, que nunca chamam o provedor. */
  resolve?: typeof resolveEvalModel;
  timeoutMs?: number;
};

async function readCases(
  file: string,
): Promise<{ ok: true; cases: EvalCases } | { ok: false; message: string }> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return { ok: false, message: `Sem casos de avaliação em ${file}` };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, message: `${file} não é um JSON válido` };
  }
  const parsed = EvalCasesSchema.safeParse(json);
  if (parsed.success) return { ok: true, cases: parsed.data };
  const problems = parsed.error.issues
    .map((issue) => `- ${issue.path.join('.')}: ${issue.message}`)
    .join('\n');
  return { ok: false, message: `Casos inválidos em ${file}:\n${problems}` };
}

/** Lê os casos da receita, roda-os com o modelo real e grava o resultado. Devolve o exit code. */
export async function evaluate({
  recipeId,
  env,
  dir = EVALS_DIR,
  log = () => undefined,
  error = () => undefined,
  resolve = resolveEvalModel,
  timeoutMs,
}: EvaluateOptions): Promise<number> {
  const found = recipeId === undefined ? undefined : getRecipe(recipeId);
  if (found === undefined || !found.ok) {
    const known = RECIPES.map((recipe) => recipe.id).join(', ');
    error(`Receita desconhecida: ${recipeId ?? '(nenhuma)'}. Use: pnpm eval <receita> (${known})`);
    return EXIT_USAGE;
  }
  const { recipe } = found;

  const resolved = resolve(env, recipe.id);
  if (!resolved.ok) {
    error(resolved.message);
    return EXIT_INVALID;
  }

  // PROVISÓRIO (platform#1259; sai na platform#1264): receita que lê a web com provedor sem busca
  // no motor rodaria sem web, com este aviso. Todo provedor tem busca hoje.
  if (recipe.readsWeb === true && searchFor(resolved.model.provider) === undefined) {
    log(
      `O provedor ${resolved.model.provider} ainda não tem busca na web no motor: a receita ${recipe.id} roda sem web, sem páginas consultadas`,
    );
  }

  const read = await readCases(path.join(dir, recipe.id, CASES_FILE));
  if (!read.ok) {
    error(read.message);
    return EXIT_INVALID;
  }

  log(
    `Avaliando ${recipe.id} v${String(recipe.version)} com ${resolved.model.id}: ${String(read.cases.cases.length)} casos`,
  );
  const result = await runCases(
    resolved.model,
    recipe,
    read.cases,
    timeoutMs === undefined ? { log } : { log, timeoutMs },
  );
  const resultFile = path.join(dir, recipe.id, RESULT_FILE);
  await writeFile(resultFile, formatResult(result));
  log(`Resultado em ${resultFile}; compare com a rodada anterior pelo git diff`);
  return hasFailure(result) ? EXIT_INVALID : EXIT_OK;
}

if (import.meta.main) {
  process.exitCode = await evaluate({
    recipeId: process.argv[2],
    env: process.env,
    log: (line) => {
      console.log(line);
    },
    error: (line) => {
      console.error(line);
    },
  });
}
