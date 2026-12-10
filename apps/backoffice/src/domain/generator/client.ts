import {
  ArticleCostSchema,
  ContentResearchSchema,
  ContentRunsSchema,
  ErrorResponseSchema,
  MissingSectionsErrorSchema,
  ProduceArticleRequestSchema,
  ProduceArticleResponseSchema,
  ProductionIdSchema,
  ProductionProgressSchema,
  RegenerateImageRequestSchema,
  RegenerateImageResponseSchema,
  RunIdSchema,
  RunRecipeRequestSchema,
  RunRecipeResponseSchema,
  RunSchema,
  RunSourceSchema,
  SaveSettingsRequestSchema,
  SettingsResponseSchema,
  SiteCostSchema,
  SiteGenerationsSchema,
  TestCallFailureSchema,
  TestCallRequestSchema,
  TestCallResponseSchema,
  type ArticleCost,
  type ContentResearch,
  type ContentRuns,
  type ProduceArticleRequest,
  type ProduceArticleResponse,
  type ProductionProgress,
  type ProfileSectionId,
  type RegenerateImageRequest,
  type RegenerateImageResponse,
  type Run,
  type RunRecipeRequest,
  type RunRecipeResponse,
  type SaveSettingsRequest,
  type SettingsResponse,
  type SiteCost,
  type SiteGenerations,
  type TestCallFailureCode,
  type TestCallRequest,
  type TestCallResponse,
} from '@orakel/generator-contract';
import { z } from 'zod';

// Cliente do motor de geração (apps/generator), no sentido Backoffice → motor, pela rede
// interna (workspace#182). Toda resposta passa pelo @orakel/generator-contract antes de ser
// usada: o que sai do contrato vira falha, nunca é repassado. A credencial só vai no cabeçalho;
// nenhuma mensagem de falha a inclui.

/** Rota da chamada de teste no motor (#1011 serve a mesma). */
export const TEST_CALL_PATH = '/v1/test-call';

/**
 * Prazo da chamada inteira. 4 s, e não 5, para o comando de teste (boot incluído) terminar em
 * até 5 s com o motor fora do ar.
 */
export const GENERATOR_TIMEOUT_MS = 4000;

/** Rota de "executar receita" no motor, para geração e ajuste (#1023 serve a mesma). */
export const RUN_RECIPE_PATH = '/v1/run-recipe';

/**
 * Prazo de "executar receita": uma geração leva bem mais que a chamada de teste. O prazo do
 * provedor no motor fica abaixo deste, para o motor responder `provider_unavailable` antes.
 */
export const GENERATOR_RUN_TIMEOUT_MS = 90_000;

/** Rota de "outra imagem por comentário" no motor (#1203 serve a mesma). */
export const REGENERATE_IMAGE_PATH = '/v1/regenerate-image';

/**
 * Prazo de "outra imagem": a rota planeja a imagem (receita), gera e grava o envio antes de
 * responder. Os prazos do motor somados (120 s) ficam abaixo deste, para ele responder antes.
 */
export const GENERATOR_IMAGE_TIMEOUT_MS = 130_000;

/** Prefixos das consultas de execuções e de custo no motor (#1036 serve as mesmas). */
export const RUNS_PATH = '/v1/runs';
export const SITES_PATH = '/v1/sites';

/**
 * Últimos segmentos das consultas das telas de custo (workspace#167), sob `SITES_PATH`: custo de
 * um artigo em `/:siteId/contents/:contentId/cost` (#1122) e gerações de um site em
 * `/:siteId/generations` (#1123).
 */
export const ARTICLE_COST_SEGMENT = 'cost';
export const SITE_GENERATIONS_SEGMENT = 'generations';

/**
 * Último segmento da consulta das fontes e das taxonomias sugeridas de um conteúdo
 * (workspace#171), sob `SITES_PATH`: `/:siteId/contents/:contentId/research` (#1176).
 */
export const CONTENT_RESEARCH_SEGMENT = 'research';

/** Rota de "produzir artigo" e prefixo do andamento no motor (#1072 serve as mesmas). */
export const PRODUCTIONS_PATH = '/v1/productions';

/** Rota da configuração do provedor de IA no motor: `GET` lê, `PUT` salva. */
export const SETTINGS_PATH = '/v1/settings';

export type GeneratorClientOptions = {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

/**
 * Motivo da falha, decidido pelo status e pelo `code` do contrato, nunca pelo texto:
 * - `unreachable`: rede recusada, nome não resolvido ou prazo esgotado;
 * - `unauthorized`: o motor recusou a credencial;
 * - `contract`: a resposta não segue o contrato (inclusive em 2xx);
 * - `generator`: o motor respondeu com um erro do contrato (provedor fora do ar, interno…);
 * - `missing_sections`: a receita exige seções do perfil ausentes ou vazias, listadas em
 *   `missingSections` (em "executar receita", em "outra imagem" e em "produzir artigo");
 * - `provider`: a chamada de teste de uma escolha de provedor e modelo falhou no provedor. O
 *   `reason` diz qual foi (`provider_not_available`, `provider_rejected` ou `provider_timeout`)
 *   e `providerStatus` leva o status HTTP do provedor na recusa (nulo nos outros casos e na
 *   recusa sem status).
 */
export type GeneratorFailureKind = 'unreachable' | 'unauthorized' | 'contract' | 'generator';

export type GeneratorFailure =
  | { kind: GeneratorFailureKind; message: string }
  | { kind: 'missing_sections'; message: string; missingSections: ProfileSectionId[] }
  | {
      kind: 'provider';
      message: string;
      reason: TestCallFailureCode;
      providerStatus: number | null;
    };

export type GeneratorResult<T> = { ok: true; value: T } | { ok: false; error: GeneratorFailure };

const fail = (kind: GeneratorFailureKind, message: string): GeneratorResult<never> => ({
  ok: false,
  error: { kind, message },
});

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

type SendOptions<T> = {
  path: string;
  /** Ausente num GET: vai sem corpo e sem `content-type`. */
  body?: unknown;
  /** Método do pedido com corpo; o padrão é POST. Sem corpo é sempre GET. */
  method?: 'POST' | 'PUT';
  defaultTimeoutMs: number;
  success: z.ZodType<T>;
  /** Traduz um erro que não é de credencial; o padrão é `commonError`. */
  onError?: (status: string, payload: unknown) => GeneratorResult<never>;
};

/**
 * POST ou PUT (com corpo) ou GET (sem) ao motor, com a credencial no cabeçalho e prazo próprio. Traduz rede e prazo em
 * `unreachable`, 401 ou `code` `unauthorized` em `unauthorized` e corpo fora do contrato em
 * `contract`. O erro do contrato vai para `onError`, que decide pelo `code`.
 */
async function send<T>(
  options: GeneratorClientOptions,
  { path, body, method = 'POST', defaultTimeoutMs, success, onError = commonError }: SendOptions<T>,
): Promise<GeneratorResult<T>> {
  const { baseUrl, token, timeoutMs = defaultTimeoutMs, fetch: doFetch = fetch } = options;
  const url = new URL(path, baseUrl);

  let response: Response;
  let payload: unknown;
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    const authorization = `Bearer ${token}`;
    response = await doFetch(
      url,
      body === undefined
        ? { method: 'GET', headers: { authorization }, signal }
        : {
            method,
            headers: { authorization, 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal,
          },
    );
    payload = await readJson(response);
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    const reason = timedOut
      ? `sem resposta em ${String(timeoutMs / 1000)} s`
      : error instanceof Error
        ? error.message
        : String(error);
    return fail('unreachable', `o motor não respondeu em ${url.origin}: ${reason}`);
  }

  const status = `HTTP ${String(response.status)}`;
  if (response.ok) {
    const parsed = success.safeParse(payload);
    if (parsed.success) return { ok: true, value: parsed.data };
    return fail('contract', `o motor respondeu fora do contrato (${status})`);
  }

  const common = ErrorResponseSchema.safeParse(payload);
  if (response.status === 401 || (common.success && common.data.error.code === 'unauthorized')) {
    return fail('unauthorized', `o motor recusou a credencial do Backoffice (${status})`);
  }
  return onError(status, payload);
}

/** Erro comum do contrato vira `generator`, com o código; o resto vira `contract`. */
function commonError(status: string, payload: unknown): GeneratorResult<never> {
  const parsed = ErrorResponseSchema.safeParse(payload);
  if (!parsed.success) {
    return fail('contract', `o motor respondeu com erro fora do contrato (${status})`);
  }
  const { code, message } = parsed.data.error;
  return fail('generator', `o motor respondeu com erro ${code} (${status}): ${message}`);
}

/** Seção exigida ausente vira `missing_sections`, com a lista; o resto segue o `commonError`. */
function missingSectionsError(status: string, payload: unknown): GeneratorResult<never> {
  const missing = MissingSectionsErrorSchema.safeParse(payload);
  if (!missing.success) return commonError(status, payload);
  const { missingSections } = missing.data.error;
  return {
    ok: false,
    error: {
      kind: 'missing_sections',
      message: `o perfil não tem as seções exigidas pela receita (${status}): ${missingSections.join(', ')}`,
      missingSections,
    },
  };
}

/** Falha da escolha testada vira `provider`, com a razão; o resto segue o `commonError`. */
function testCallError(status: string, payload: unknown): GeneratorResult<never> {
  const failure = TestCallFailureSchema.safeParse(payload);
  if (!failure.success) return commonError(status, payload);
  const { error } = failure.data;
  return {
    ok: false,
    error: {
      kind: 'provider',
      message: `o teste da escolha falhou com ${error.code} (${status}): ${error.message}`,
      reason: error.code,
      providerStatus: error.code === 'provider_rejected' ? error.providerStatus : null,
    },
  };
}

/** Provedor e modelo a testar antes de salvar; o modelo vai no formato do catálogo do motor. */
export type TestCallChoice = Required<Pick<TestCallRequest, 'provider' | 'model'>>;

/**
 * Pede ao motor a chamada de teste ao LLM e devolve texto, modelo e uso já validados. Sem
 * `choice`, o motor usa o modelo padrão dele. Com `choice`, testa essa escolha de provedor e
 * modelo sem gravá-la (workspace#200): a falha no provedor volta como `provider`, com a razão,
 * e o modelo fora do catálogo como `generator` (bad_request).
 */
export async function testCall(
  options: GeneratorClientOptions,
  prompt: string,
  choice?: TestCallChoice,
): Promise<GeneratorResult<TestCallResponse>> {
  return send(options, {
    path: TEST_CALL_PATH,
    body: TestCallRequestSchema.parse(
      choice === undefined
        ? { prompt }
        : { prompt, provider: choice.provider, model: choice.model },
    ),
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: TestCallResponseSchema,
    onError: testCallError,
  });
}

/**
 * Executa uma receita no motor, em geração ou ajuste (o `mode` do pedido decide), e devolve a
 * saída com receita, versão, modelo, uso e resumo já validados pelo contrato. A saída segue
 * `unknown`: quem consome a valida pelo schema de saída da receita.
 */
export async function runRecipe(
  options: GeneratorClientOptions,
  request: RunRecipeRequest,
): Promise<GeneratorResult<RunRecipeResponse>> {
  return send(options, {
    path: RUN_RECIPE_PATH,
    body: RunRecipeRequestSchema.parse(request),
    defaultTimeoutMs: GENERATOR_RUN_TIMEOUT_MS,
    success: RunRecipeResponseSchema,
    onError: missingSectionsError,
  });
}

/**
 * Pede ao motor outra imagem no lugar de uma do conteúdo, a partir do comentário de quem revisa
 * (workspace#173, R5), e devolve a chave do envio já registrado e o texto alternativo novo,
 * validados pelo contrato. A mídia ainda pode estar em processamento: quem chama acompanha o
 * envio pela chave. Seção exigida ausente no perfil volta como `missing_sections`.
 */
export async function regenerateImage(
  options: GeneratorClientOptions,
  request: RegenerateImageRequest,
): Promise<GeneratorResult<RegenerateImageResponse>> {
  return send(options, {
    path: REGENERATE_IMAGE_PATH,
    body: RegenerateImageRequestSchema.parse(request),
    defaultTimeoutMs: GENERATOR_IMAGE_TIMEOUT_MS,
    success: RegenerateImageResponseSchema,
    onError: missingSectionsError,
  });
}

/** Período de datas inclusivas, em UTC (`AAAA-MM-DD`), como o motor soma. */
export type CostPeriod = { from: string; to: string };

const PeriodSchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .refine((period) => period.from <= period.to, 'período com início depois do fim');
const SiteIdSchema = RunSourceSchema.shape.siteId;
const ContentIdSchema = z.number().int().positive();

const segment = (value: string | number) => encodeURIComponent(String(value));

// Consultas de execuções e de custo (workspace#185, R3): o Backoffice nunca lê as tabelas do
// motor, pede a ele. Argumento fora do formato é erro de programação e não chega ao motor, como
// o pedido inválido das chamadas acima. Execução inexistente volta como `generator` (not_found).

/** Uma execução registrada pelo motor: receita e versão, modelo, entradas, custo e duração. */
export async function getRun(
  options: GeneratorClientOptions,
  runId: string,
): Promise<GeneratorResult<Run>> {
  return send(options, {
    path: `${RUNS_PATH}/${segment(RunIdSchema.parse(runId))}`,
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: RunSchema,
  });
}

/** As execuções de um conteúdo de um site, da mais antiga à mais recente, com o custo somado. */
export async function getContentRuns(
  options: GeneratorClientOptions,
  siteId: string,
  contentId: number,
): Promise<GeneratorResult<ContentRuns>> {
  const site = segment(SiteIdSchema.parse(siteId));
  const content = segment(ContentIdSchema.parse(contentId));
  return send(options, {
    path: `${SITES_PATH}/${site}/contents/${content}/runs`,
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: ContentRunsSchema,
  });
}

/** O custo conhecido de um site num período e quantas execuções ficaram com custo desconhecido. */
export async function getSiteCost(
  options: GeneratorClientOptions,
  siteId: string,
  period: CostPeriod,
): Promise<GeneratorResult<SiteCost>> {
  const site = segment(SiteIdSchema.parse(siteId));
  const query = new URLSearchParams(PeriodSchema.parse(period));
  return send(options, {
    path: `${SITES_PATH}/${site}/cost?${query.toString()}`,
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: SiteCostSchema,
  });
}

/**
 * O custo de um conteúdo de um site por produção e por etapa, com as tentativas e o total. Sem
 * produção registrada, a lista vem vazia e o total zerado.
 */
export async function getArticleCost(
  options: GeneratorClientOptions,
  siteId: string,
  contentId: number,
): Promise<GeneratorResult<ArticleCost>> {
  const site = segment(SiteIdSchema.parse(siteId));
  const content = segment(ContentIdSchema.parse(contentId));
  return send(options, {
    path: `${SITES_PATH}/${site}/contents/${content}/${ARTICLE_COST_SEGMENT}`,
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: ArticleCostSchema,
  });
}

/**
 * As fontes consultadas e as taxonomias sugeridas de um conteúdo, da produção que o entregou.
 * Sem produção, as duas listas vêm vazias.
 */
export async function getContentResearch(
  options: GeneratorClientOptions,
  siteId: string,
  contentId: number,
): Promise<GeneratorResult<ContentResearch>> {
  const site = segment(SiteIdSchema.parse(siteId));
  const content = segment(ContentIdSchema.parse(contentId));
  return send(options, {
    path: `${SITES_PATH}/${site}/contents/${content}/${CONTENT_RESEARCH_SEGMENT}`,
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: ContentResearchSchema,
  });
}

/**
 * As gerações de um site num período (uma linha por produção de artigo, uma por geração
 * assistida), com o total e os totais por grupo, que o contrato confere contra as linhas.
 */
export async function getSiteGenerations(
  options: GeneratorClientOptions,
  siteId: string,
  period: CostPeriod,
): Promise<GeneratorResult<SiteGenerations>> {
  const site = segment(SiteIdSchema.parse(siteId));
  const query = new URLSearchParams(PeriodSchema.parse(period));
  return send(options, {
    path: `${SITES_PATH}/${site}/${SITE_GENERATIONS_SEGMENT}?${query.toString()}`,
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: SiteGenerationsSchema,
  });
}

// Produzir artigo e consultar o andamento (workspace#186, R1 e R6). O motor responde ao pedido
// sem esperar etapa nenhuma, então as duas chamadas usam o prazo curto. Produção inexistente
// volta como `generator` (not_found), como a execução inexistente.

/**
 * Pede ao motor a produção de um artigo e devolve o id da produção. Perfil sem as seções que o
 * pipeline exige volta como `missing_sections` (platform#1305): o motor não cria a produção.
 */
export async function produceArticle(
  options: GeneratorClientOptions,
  request: ProduceArticleRequest,
): Promise<GeneratorResult<ProduceArticleResponse>> {
  return send(options, {
    path: PRODUCTIONS_PATH,
    body: ProduceArticleRequestSchema.parse(request),
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: ProduceArticleResponseSchema,
    onError: missingSectionsError,
  });
}

/** O andamento de uma produção: status, etapa atual, etapas concluídas e, na parada, o motivo. */
export async function getProductionProgress(
  options: GeneratorClientOptions,
  productionId: string,
): Promise<GeneratorResult<ProductionProgress>> {
  return send(options, {
    path: `${PRODUCTIONS_PATH}/${segment(ProductionIdSchema.parse(productionId))}`,
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: ProductionProgressSchema,
  });
}

// Configuração do provedor de IA (workspace#200): fica no motor, e o Backoffice só a lê e a
// salva. A resposta das duas chamadas é a mesma (a configuração em vigor, os provedores e os
// modelos de cada um) e nunca leva chave de provedor. Escolha recusada pelo motor (provedor
// indisponível, modelo fora do catálogo, receita fora do registro) volta como `generator`
// (bad_request). A escolha de imagem (workspace#205) vai nas mesmas duas chamadas: a resposta
// traz a que está em vigor e os provedores de imagem, e o pedido a leva em `image`, opcional;
// sem ela, o motor mantém a escolha de imagem já salva.

/** A configuração em vigor, a disponibilidade dos provedores, de texto e de imagem, e os modelos de cada um. */
export async function getSettings(
  options: GeneratorClientOptions,
): Promise<GeneratorResult<SettingsResponse>> {
  return send(options, {
    path: SETTINGS_PATH,
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: SettingsResponseSchema,
  });
}

/**
 * Salva a escolha de texto (substitui a anterior) e, se vier, a de imagem, com o e-mail de quem
 * salvou, e devolve a configuração nova.
 */
export async function saveSettings(
  options: GeneratorClientOptions,
  request: SaveSettingsRequest,
): Promise<GeneratorResult<SettingsResponse>> {
  return send(options, {
    path: SETTINGS_PATH,
    method: 'PUT',
    body: SaveSettingsRequestSchema.parse(request),
    defaultTimeoutMs: GENERATOR_TIMEOUT_MS,
    success: SettingsResponseSchema,
  });
}
