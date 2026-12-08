// Ambiente do motor, validado no boot (ADR 0034). As mensagens de erro citam o nome da
// variável e nunca o valor: o token e a chave do provedor passariam para o log.
import { IMAGE_PLAN_BODY_IMAGES_LIMIT } from '@orakel/generator-contract';
import { z } from 'zod';
import { RECIPES } from './recipes/registry.ts';

/** Vazio conta como ausente: o compose repassa variável não definida como ''. */
const blankAsUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

/**
 * Modelo do LLM: `fixture` (sem rede, para os testes), `anthropic:<modelo>`, `openai:<modelo>`
 * (platform#1258) ou `openrouter:<fornecedor>/<modelo>`, com a variante opcional do OpenRouter
 * depois de um segundo `:` (`openrouter:<fornecedor>/<modelo>:<variante>`). Cada provedor de texto
 * que o motor sabe chamar acrescenta aqui o formato dele.
 */
export const DEFAULT_LLM_MODEL = 'anthropic:claude-haiku-5-5';
const MODEL_NAME = '[a-z0-9][a-z0-9._-]*';
const LLM_MODEL_FORMAT = new RegExp(
  `^(fixture|(anthropic|openai):[a-z0-9][a-z0-9.-]*|openrouter:${MODEL_NAME}/${MODEL_NAME}(:${MODEL_NAME})?)$`,
);
const LLM_MODEL_HINT =
  'fixture, anthropic:<modelo>, openai:<modelo> ou openrouter:<fornecedor>/<modelo>';
const llmModel = z.string().regex(LLM_MODEL_FORMAT, `Use ${LLM_MODEL_HINT}`);

/**
 * Modelo de imagem do motor (platform#1195): `fixture` (sem rede), `google:gemini-<modelo>`
 * (ADR 0037 da raiz) ou `openrouter:<fornecedor>/<modelo>` (ADR 0042 da raiz). Do Google, só os
 * modelos Gemini de imagem: o `@ai-sdk/google` recusa os demais na primeira chamada, e aqui a
 * recusa fica no boot. Do OpenRouter, o identificador vai inteiro, com a barra, como está na
 * página do modelo. Cada provedor acrescenta aqui o formato `<provedor>:<modelo>` dele.
 */
export const DEFAULT_IMAGE_MODEL = 'fixture';
const IMAGE_MODEL_FORMAT =
  /^(fixture|google:gemini-[a-z0-9][a-z0-9.-]*|openrouter:[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*)$/;
const imageModel = z
  .string()
  .regex(
    IMAGE_MODEL_FORMAT,
    'Use fixture, google:gemini-<modelo> ou openrouter:<fornecedor>/<modelo>',
  );

/** Modelo de cada receita, pelo id dela; a receita fora do mapa usa o LLM_MODEL. */
export type RecipeModels = Readonly<Record<string, string>>;

const RECIPE_IDS: readonly string[] = RECIPES.map((recipe) => recipe.id);

/**
 * Mapa receita → modelo em JSON, no molde do LLM_PRICING do Backoffice. Os problemas ficam na
 * raiz da variável, sem o id nem o modelo no caminho: a mensagem nunca repete o valor.
 */
const llmRecipeModels = z.string().transform((value, ctx): RecipeModels => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Use um JSON válido' });
    return z.NEVER;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    ctx.addIssue({ code: 'custom', message: 'Use um objeto {"<receita>": "<modelo>"}' });
    return z.NEVER;
  }
  const entries = Object.entries(parsed);
  if (entries.some(([recipeId]) => !RECIPE_IDS.includes(recipeId))) {
    ctx.addIssue({
      code: 'custom',
      message: `Há receita fora do registro; use: ${RECIPE_IDS.join(', ')}`,
    });
  }
  if (entries.some(([, model]) => typeof model !== 'string' || !LLM_MODEL_FORMAT.test(model))) {
    ctx.addIssue({
      code: 'custom',
      message: `Há modelo inválido; use ${LLM_MODEL_HINT}`,
    });
  }
  return Object.fromEntries(entries);
});

/** Tentativas de cada etapa de produção, quando o ambiente não define. */
export const DEFAULT_STAGE_MAX_ATTEMPTS = 3;
/** Teto de custo por artigo, em dólares, enquanto a rodada real não define o valor. */
export const DEFAULT_PRODUCTION_COST_CEILING_USD = 1;
/** Padrão provisório do teto de produções simultâneas; o definitivo sai de uma rodada real. */
export const DEFAULT_MAX_RUNNING_PRODUCTIONS = 2;
/** Máximo de imagens no corpo do artigo, quando o ambiente não define (workspace#173). */
export const DEFAULT_ARTICLE_BODY_IMAGES_MAX = 2;

const EnvObjectSchema = z.object({
  /** Porta do servidor HTTP, só na rede interna. */
  GENERATOR_PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  /** Versão em execução, devolvida pela saúde: a tag de imagem (a mesma do Backoffice). */
  GENERATOR_VERSION: z.string().min(1).default('local'),
  /**
   * Credencial que o Backoffice manda para chamar o motor. Não é o GENERATOR_TOKEN, que
   * autentica o sentido contrário (motor → Backoffice): um token por consumidor.
   */
  GENERATOR_SERVICE_TOKEN: z.string().min(32, 'O token tem pelo menos 32 caracteres'),
  /**
   * Backoffice visto pelo motor, na rede interna (http://backoffice-web:3000 no compose): a API
   * de exportação, para ler o publicado. Nunca o hostname público, que bloqueia /api/export.
   */
  BACKOFFICE_URL: blankAsUndefined(z.url()),
  /**
   * Credencial do motor no Backoffice (motor → Backoffice), a mesma que o Backoffice espera.
   * Nunca vai para log, erro, resposta nem banco.
   */
  GENERATOR_TOKEN: blankAsUndefined(z.string().min(32, 'O token tem pelo menos 32 caracteres')),
  /**
   * Postgres do motor: a mesma URL do Backoffice (sem papel próprio), com os dados no schema
   * `generator` (ADR 0034). O compose a monta a partir de POSTGRES_USER e POSTGRES_PASSWORD.
   */
  DATABASE_URL: blankAsUndefined(z.url()),
  /**
   * Armazenamento de mídia (S3: SeaweedFS no local, R2 em produção), onde o motor só grava envios
   * novos em `media-originals/uploads/` (ADR 0036). Mesmo endpoint do Backoffice, credencial
   * própria: no R2, um token Object Read & Write restrito ao bucket `media-originals` (o R2 não
   * restringe por prefixo; quem restringe é o src/storage/uploads.ts). O compose de produção
   * monta a chave e o segredo a partir de GENERATOR_S3_ACCESS_KEY_ID e
   * GENERATOR_S3_SECRET_ACCESS_KEY. Nenhum dos dois vai para log, erro, resposta nem banco.
   */
  S3_ENDPOINT: blankAsUndefined(z.url('Use a URL do armazenamento S3')),
  S3_ACCESS_KEY_ID: blankAsUndefined(z.string({ error: 'Defina a chave de acesso do S3' })),
  S3_SECRET_ACCESS_KEY: blankAsUndefined(z.string({ error: 'Defina o segredo do S3' })),
  /** Modelo padrão do motor; `fixture` responde sem chamar o provedor. */
  LLM_MODEL: blankAsUndefined(llmModel.default(DEFAULT_LLM_MODEL)),
  /** Modelo por receita (workspace#184); a receita que ele não cita usa o LLM_MODEL. */
  LLM_RECIPE_MODELS: blankAsUndefined(llmRecipeModels.default({})),
  /**
   * Chave da Anthropic; obrigatória quando LLM_MODEL ou LLM_RECIPE_MODELS têm um modelo
   * `anthropic:`. O compose de produção a monta a partir de GENERATOR_LLM_API_KEY.
   */
  LLM_API_KEY: blankAsUndefined(z.string().min(1).optional()),
  /**
   * Chaves dos outros provedores de texto (workspace#201), uma por provedor. O boot só exige a do
   * provedor de um modelo da instalação (LLM_MODEL e LLM_RECIPE_MODELS); o provedor salvo na
   * configuração sem chave falha a geração, não a subida (llm/model.ts). O compose de produção
   * as monta a partir de GENERATOR_OPENAI_API_KEY e
   * GENERATOR_OPENROUTER_API_KEY. Nunca vão para log, erro, resposta nem banco.
   */
  OPENAI_API_KEY: blankAsUndefined(z.string().min(1).optional()),
  OPENROUTER_API_KEY: blankAsUndefined(z.string().min(1).optional()),
  /**
   * Modelo da geração de imagem (platform#1195), à parte do LLM_MODEL: outro tipo de modelo,
   * cobrado por imagem. `fixture` devolve um PNG fixo sem chamar o provedor. É o da instalação:
   * vale enquanto ninguém salvou a escolha de imagem, que a geração lê a cada imagem
   * (platform#1275). O boot só exige a chave do provedor dele; a do provedor salvo é conferida na
   * geração.
   */
  IMAGE_MODEL: blankAsUndefined(imageModel.default(DEFAULT_IMAGE_MODEL)),
  /**
   * Chave do Google para imagem (ADR 0037 da raiz), à parte da LLM_API_KEY: outro provedor, outra
   * rotação. Obrigatória com `google:` no IMAGE_MODEL; com `openrouter:`, a imagem usa a
   * OPENROUTER_API_KEY dos textos (ADR 0042 da raiz) e esta fica dispensada. O compose de produção a monta a partir de
   * GENERATOR_IMAGE_API_KEY. Nunca vai para log, erro, resposta nem banco.
   */
  IMAGE_API_KEY: blankAsUndefined(z.string().min(1).optional()),
  /**
   * Rastreio de erros no projeto do motor no Sentry, separado do Backoffice (o production.env o
   * guarda como GENERATOR_SENTRY_DSN). Vazio desliga, sem barrar o boot.
   */
  SENTRY_DSN: blankAsUndefined(z.url('Use a URL do DSN do Sentry').optional()),
  /**
   * Prazo, em minutos, sem etapa concluída até a produção em curso parar como `stalled`
   * (platform#1068). Padrão provisório; o definitivo vem da rodada real (workspace#186).
   */
  PRODUCTION_STALL_MINUTES: blankAsUndefined(
    z.coerce.number().int().min(1, 'Use um número inteiro de minutos, a partir de 1').default(60),
  ),
  /**
   * Tentativas de cada etapa de produção, a primeira inclusa (`max_attempts` do job, platform#1069).
   * Esgotadas, a produção para com `attempts_exhausted`. Padrão provisório até a rodada real.
   */
  PRODUCTION_STAGE_MAX_ATTEMPTS: blankAsUndefined(
    z.coerce
      .number()
      .int('Use um número inteiro de tentativas')
      .min(1, 'Use ao menos 1 tentativa')
      .max(25, 'Use no máximo 25 tentativas')
      .default(DEFAULT_STAGE_MAX_ATTEMPTS),
  ),
  /**
   * Teto de custo por artigo, em dólares (platform#1071): a produção cujo custo conhecido passa
   * dele para antes da etapa seguinte. Padrão provisório, até a rodada real definir o valor.
   */
  PRODUCTION_COST_CEILING_USD: blankAsUndefined(
    z.coerce
      .number({ error: 'Use um número em dólares, como 1.00' })
      .positive('Use um valor maior que zero')
      .default(DEFAULT_PRODUCTION_COST_CEILING_USD),
  ),
  /**
   * Teto de artigos em produção ao mesmo tempo (platform#1070): conta produções `running`, não
   * etapas; a produção além dele espera a vez (src/productions/admission.ts).
   */
  GENERATOR_MAX_RUNNING_PRODUCTIONS: blankAsUndefined(
    z.coerce
      .number()
      .int('Use um número inteiro')
      .min(1, 'Use 1 ou mais')
      .default(DEFAULT_MAX_RUNNING_PRODUCTIONS),
  ),
  /**
   * Máximo de imagens no corpo de um artigo (platform#1200), o mesmo para todos os sites: o plano
   * de imagens com mais que isso é saída inválida. 0 deixa o artigo só com a capa. Nunca passa do
   * teto fixo do contrato (IMAGE_PLAN_BODY_IMAGES_LIMIT).
   */
  ARTICLE_BODY_IMAGES_MAX: blankAsUndefined(
    z.coerce
      .number()
      .int('Use um número inteiro de imagens')
      .min(0, 'Use 0 ou mais')
      .max(
        IMAGE_PLAN_BODY_IMAGES_LIMIT,
        `Use no máximo ${String(IMAGE_PLAN_BODY_IMAGES_LIMIT)} imagens`,
      )
      .default(DEFAULT_ARTICLE_BODY_IMAGES_MAX),
  ),
  /**
   * Incoming Webhook do canal de alertas (platform#1093), o mesmo do aviso de erros do
   * Backoffice: a produção que para publica o aviso nele. Vazio, o motor sobe e não avisa. É o
   * segredo: nunca vai para log nem para a mensagem.
   */
  SLACK_WEBHOOK_URL: blankAsUndefined(
    z.url({ protocol: /^https$/, error: 'Use a URL https do Incoming Webhook' }).optional(),
  ),
  /**
   * Endereço do projeto no Healthchecks.io, sem o nome do sinal (platform#1092): a fila do motor
   * envia o sinal `generator` a cada 5 minutos. Vazia desliga o envio. Contém a ping key: nunca
   * vai para log nem para a mensagem de erro.
   */
  HEARTBEAT_BASE_URL: blankAsUndefined(
    z.url('Use uma URL, como https://hc-ping.com/<ping key>').optional(),
  ),
});

/**
 * Regra cruzada roda mesmo com outro campo inválido, para o check-env listar tudo numa rodada
 * (platform#1020); sem o `when`, o Zod a pula quando o objeto já tem issue. Fica calada quando a
 * própria condição é inválida: esse campo já tem a linha dele.
 */
const whenValid =
  (...fields: string[]) =>
  (payload: z.core.ParsePayload): boolean =>
    !payload.issues.some((issue) => fields.includes(String(issue.path?.[0])));

/** Algum modelo da instalação (o padrão ou o de uma receita) é do provedor? */
const usesProvider = (
  env: { LLM_MODEL: string; LLM_RECIPE_MODELS: RecipeModels },
  provider: string,
): boolean =>
  [env.LLM_MODEL, ...Object.values(env.LLM_RECIPE_MODELS)].some((id) =>
    id.startsWith(`${provider}:`),
  );

/**
 * Cada modelo da instalação exige a chave do provedor dele, já na subida: o boot os resolve
 * (llm/model.ts), e sem a chave cairia ali, fora da lista do check-env. `fixture` dispensa todas.
 */
export const EnvSchema = EnvObjectSchema.refine(
  (env) => env.LLM_API_KEY !== undefined || !usesProvider(env, 'anthropic'),
  {
    message:
      'Defina LLM_API_KEY, ou use fixture em LLM_MODEL e LLM_RECIPE_MODELS para responder sem LLM',
    path: ['LLM_API_KEY'],
    when: whenValid('LLM_MODEL', 'LLM_RECIPE_MODELS'),
  },
)
  .refine((env) => env.OPENAI_API_KEY !== undefined || !usesProvider(env, 'openai'), {
    message: 'Defina OPENAI_API_KEY para usar um modelo openai: em LLM_MODEL ou LLM_RECIPE_MODELS',
    path: ['OPENAI_API_KEY'],
    when: whenValid('LLM_MODEL', 'LLM_RECIPE_MODELS'),
  })
  .refine((env) => env.OPENROUTER_API_KEY !== undefined || !usesProvider(env, 'openrouter'), {
    message: 'Defina OPENROUTER_API_KEY: LLM_MODEL ou LLM_RECIPE_MODELS usam o OpenRouter',
    path: ['OPENROUTER_API_KEY'],
    when: whenValid('LLM_MODEL', 'LLM_RECIPE_MODELS'),
  })
  /** A chave de imagem do Google só é exigida quando o modelo de imagem é do Google. */
  .refine((env) => env.IMAGE_API_KEY !== undefined || !env.IMAGE_MODEL.startsWith('google:'), {
    message: 'Defina IMAGE_API_KEY, ou use fixture em IMAGE_MODEL para gerar imagem sem provedor',
    path: ['IMAGE_API_KEY'],
    when: whenValid('IMAGE_MODEL'),
  })
  /** A imagem pelo OpenRouter usa a chave dos textos; sem ela, o boot para aqui. */
  .refine(
    (env) => env.OPENROUTER_API_KEY !== undefined || !env.IMAGE_MODEL.startsWith('openrouter:'),
    {
      message:
        'Defina OPENROUTER_API_KEY para gerar imagem pelo OpenRouter, ou use fixture em IMAGE_MODEL',
      path: ['OPENROUTER_API_KEY'],
      when: whenValid('IMAGE_MODEL'),
    },
  );
export type Env = z.infer<typeof EnvSchema>;

/**
 * Só o que as migrações (src/bin/migrate.ts) leem: o one-shot não precisa do token nem da chave
 * do LLM, e não deve ser barrado por elas.
 */
export const DatabaseEnvSchema = EnvObjectSchema.pick({ DATABASE_URL: true });

/**
 * Só o que a avaliação de receitas (src/bin/eval.ts) lê: roda à mão, fora do motor, e não
 * precisa do token nem do banco. A recusa de `fixture` e de chave ausente fica no próprio bin.
 */
export const EvalEnvSchema = EnvObjectSchema.pick({
  LLM_MODEL: true,
  LLM_RECIPE_MODELS: true,
  LLM_API_KEY: true,
  OPENAI_API_KEY: true,
  OPENROUTER_API_KEY: true,
});
export type EvalEnv = z.infer<typeof EvalEnvSchema>;

export class EnvError extends Error {
  override name = 'EnvError';
}

/** Valida o ambiente; a mensagem lista cada variável com problema, sem o valor recebido. */
export function parseEnv(env: NodeJS.ProcessEnv): Env {
  const parsed = EnvSchema.safeParse(env);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new EnvError(`Variáveis do motor inválidas — ${problems}`);
}
