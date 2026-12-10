// Contrato HTTP entre o Backoffice e o motor de geração (apps/generator), que conversam pela
// rede interna. Pacote à parte, só com Zod, porque um app não importa o outro: o motor valida
// o que recebe e o que devolve, o Backoffice valida a resposta antes de usar.
//
//   saúde           motor → Backoffice   HealthSchema
//   chamada de teste Backoffice → motor  TestCallRequestSchema
//                    motor → Backoffice  TestCallResponseSchema
//                    falha               TestCallErrorResponseSchema (com escolha no pedido)
//   executar receita Backoffice → motor  RunRecipeRequestSchema (geração ou ajuste)
//                    motor → Backoffice  RunRecipeResponseSchema
//                    falha               RunRecipeErrorResponseSchema
//   execuções        motor → Backoffice  RunSchema (uma), ContentRunsSchema (de um conteúdo)
//   custo            motor → Backoffice  SiteCostSchema (total de um site num período)
//   produzir artigo  Backoffice → motor  ProduceArticleRequestSchema
//                    motor → Backoffice  ProduceArticleResponseSchema (id da produção)
//                    falha               RunRecipeErrorResponseSchema (seção do perfil ausente)
//   andamento        motor → Backoffice  ProductionProgressSchema
//   avaliação        motor → Backoffice  ArticleAssessmentSchema (nota, parecer e sinais)
//   custo do artigo  motor → Backoffice  ArticleCostSchema (por produção e por etapa)
//   gerações do site motor → Backoffice  SiteGenerationsSchema (lista, grupos e total no período)
//   configuração    motor → Backoffice  SettingsResponseSchema (em vigor, provedores e modelos)
//                    Backoffice → motor  SaveSettingsRequestSchema (a escolha e quem salvou)
//   qualquer falha   motor → Backoffice  ErrorResponseSchema
import { z } from 'zod';

export const CONTRACT_VERSION = 1;

export const HealthSchema = z.object({
  status: z.literal('ok'),
  /** Versão do motor em execução (a mesma tag de imagem do Backoffice). */
  version: z.string().min(1),
  contractVersion: z.literal(CONTRACT_VERSION),
});
export type Health = z.infer<typeof HealthSchema>;

/**
 * Provedores de IA que a configuração pode escolher (workspace#200). `fixture` não entra: é o
 * modo simulado da instalação, nunca uma escolha.
 */
export const SETTINGS_PROVIDERS = ['anthropic', 'openai', 'openrouter'] as const;
export const SettingsProviderSchema = z.enum(SETTINGS_PROVIDERS);
export type SettingsProvider = z.infer<typeof SettingsProviderSchema>;

/** Modelo no formato do `LLM_MODEL` do motor: `<provedor>:<modelo>` ou `fixture`. */
export const SETTINGS_MODEL_MAX_LENGTH = 200;
export const SettingsModelSchema = z.string().min(1).max(SETTINGS_MODEL_MAX_LENGTH);

/**
 * Pedido da chamada de teste. `provider` e `model` são a escolha a testar antes de salvar
 * (workspace#200) e vão sempre juntos; sem eles, o motor usa o modelo padrão dele.
 */
export const TestCallRequestSchema = z
  .object({
    prompt: z.string().trim().min(1).max(4000),
    provider: SettingsProviderSchema.optional(),
    model: SettingsModelSchema.optional(),
  })
  .refine(
    ({ provider, model }) => (provider === undefined) === (model === undefined),
    'provider e model vão juntos',
  );
export type TestCallRequest = z.infer<typeof TestCallRequestSchema>;

/** Uso em tokens, separado por tipo porque o provedor cobra cada um por um preço. */
export const UsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const TestCallResponseSchema = z.object({
  text: z.string(),
  /** Modelo que respondeu de fato, para o custo ser calculado depois. */
  model: z.string().min(1),
  usage: UsageSchema,
});
export type TestCallResponse = z.infer<typeof TestCallResponseSchema>;

/**
 * Seções do perfil do site, na ordem em que aparecem para a pessoa: tema e público, linha
 * editorial e estilo, SEO, monetização, estilo visual e ficha de fatos. Os rótulos ficam com a
 * interface; o contrato só conhece os ids.
 */
export const PROFILE_SECTION_IDS = [
  'theme_audience',
  'editorial_style',
  'seo',
  'monetization',
  'visual_style',
  'fact_sheet',
] as const;
export const ProfileSectionIdSchema = z.enum(PROFILE_SECTION_IDS);
export type ProfileSectionId = z.infer<typeof ProfileSectionIdSchema>;

/** Tetos de tamanho, em caracteres, de cada texto que vai ao motor ou volta dele. */
export const PROFILE_SECTION_MAX_LENGTH = 20_000;
export const EXTRA_INSTRUCTIONS_MAX_LENGTH = 4000;
export const COMMENT_MAX_LENGTH = 2000;
export const SUMMARY_MAX_LENGTH = 2000;
/** Material de consulta (texto lido da web ou de um anexo): teto de cada item e da lista. */
export const REFERENCE_MAX_LENGTH = 20_000;
export const REFERENCES_MAX_COUNT = 10;
/** Pedido livre da pessoa (uma descrição de poucas linhas, workspace#165). */
export const REQUEST_MAX_LENGTH = 4000;
/** Teto do tema da pauta, no pedido de produzir artigo e nas sugestões de pauta. */
export const BRIEF_MAX_LENGTH = 4000;
/** Lote de sugestões de pauta (workspace#169, R3): quantidade de temas pedida de uma vez. */
export const SUGGESTIONS_MIN_COUNT = 1;
export const SUGGESTIONS_MAX_COUNT = 20;
/**
 * Temas existentes que as sugestões não repetem: as pautas do site, mandadas pelo Backoffice.
 * Teto de itens e da soma dos caracteres (≈ 25 mil tokens), porque a fila cresce com as pautas
 * já entregues; escolher o que mandar acima dele é do Backoffice.
 */
export const EXISTING_TOPICS_MAX_COUNT = 1000;
export const EXISTING_TOPICS_MAX_TOTAL_LENGTH = 100_000;

/**
 * Perfil como mapa seção → texto. Seção ausente ou vazia não é erro de contrato: quem decide
 * se ela falta é a receita, que responde com MissingSectionsErrorSchema. Id desconhecido é.
 * A ficha de fatos trafega como texto; estruturá-la depois é mudança aditiva.
 */
export const ProfileSchema = z.partialRecord(
  ProfileSectionIdSchema,
  z.string().trim().max(PROFILE_SECTION_MAX_LENGTH),
);
export type Profile = z.infer<typeof ProfileSchema>;

/** Resumo do que já foi alterado no texto: o motor o escreve, a tela o guarda e o reenvia. */
export const SummarySchema = z.string().trim().max(SUMMARY_MAX_LENGTH);

/**
 * De onde vem a geração: o site e, dentro dele, o conteúdo (id inteiro por site, como no
 * Backoffice). Conteúdo só existe dentro do site, então "conteúdo sem site" não tem forma.
 * A execução sem origem (a tela de exemplo) não entra no total de nenhum site.
 */
export const RunSourceSchema = z.object({
  siteId: z.string().min(1).max(100),
  contentId: z.number().int().positive().optional(),
});
export type RunSource = z.infer<typeof RunSourceSchema>;

/** Id opaco da execução registrada pelo motor; o Backoffice só o guarda e o devolve. */
export const RunIdSchema = z.string().min(1).max(100);

/** Entradas comuns à geração e ao ajuste; a execução registrada as guarda como vieram. */
const inputFields = {
  profile: ProfileSchema,
  /** Instruções extras do site para este tipo de texto; a receita prevalece no estrutural. */
  extraInstructions: z.string().trim().max(EXTRA_INSTRUCTIONS_MAX_LENGTH).optional(),
};

/**
 * Material de consulta (workspace#187, R6; platform#1094): conteúdo não confiável, como o lido
 * da web ou de um anexo. O motor o leva ao modelo num bloco próprio, como consulta e nunca como
 * instrução. Opcional para o contrato seguir aditivo na versão 1.
 */
const referenceFields = {
  references: z
    .array(z.string().trim().min(1).max(REFERENCE_MAX_LENGTH))
    .max(REFERENCES_MAX_COUNT)
    .optional(),
};

/**
 * Pedido livre da pessoa (workspace#165, R2; platform#1108): o texto que ela escreveu para esta
 * geração, como a descrição curta do site na receita do perfil. Diferente de `extraInstructions`,
 * que são do site para um tipo de texto. Opcional para o contrato seguir aditivo na versão 1.
 */
const requestFields = {
  request: z.string().trim().min(1).max(REQUEST_MAX_LENGTH).optional(),
};

/**
 * Lote de sugestões (workspace#169, R3; platform#1145): a quantidade de temas pedida e os temas
 * existentes que não podem se repetir. Opcionais para o contrato seguir aditivo na versão 1;
 * a receita que precisa da quantidade a exige.
 */
const suggestionFields = {
  quantity: z.number().int().min(SUGGESTIONS_MIN_COUNT).max(SUGGESTIONS_MAX_COUNT).optional(),
  existingTopics: z
    .array(z.string().trim().min(1).max(BRIEF_MAX_LENGTH))
    .max(EXISTING_TOPICS_MAX_COUNT)
    .refine(
      (topics) =>
        topics.reduce((total, topic) => total + topic.length, 0) <=
        EXISTING_TOPICS_MAX_TOTAL_LENGTH,
      `Os temas existentes passam de ${String(EXISTING_TOPICS_MAX_TOTAL_LENGTH)} caracteres somados`,
    )
    .optional(),
};

const runRecipeBase = {
  recipeId: z.string().min(1).max(100),
  ...inputFields,
  ...referenceFields,
  ...requestFields,
  ...suggestionFields,
};

const adjustFields = {
  /** Proposta aberta na tela, no formato de saída da receita (o motor a valida). */
  currentOutput: z.unknown(),
  comment: z.string().trim().min(1).max(COMMENT_MAX_LENGTH),
  summary: SummarySchema,
};

/** Origem da geração, para o custo ser somado por site e por conteúdo. */
const source = { source: RunSourceSchema.optional() };

export const RunRecipeRequestSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('generate'), ...runRecipeBase, ...source }),
  z.object({ mode: z.literal('adjust'), ...runRecipeBase, ...adjustFields, ...source }),
]);
export type RunRecipeRequest = z.infer<typeof RunRecipeRequestSchema>;

/** Receita e versão que produziram uma saída. */
export const RecipeRefSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive(),
});
export type RecipeRef = z.infer<typeof RecipeRefSchema>;

export const RunRecipeResponseSchema = z.object({
  /** Saída no formato da receita; quem consome valida com o schema de saída dela. */
  output: z.unknown(),
  recipe: RecipeRefSchema,
  model: z.string().min(1),
  usage: UsageSchema,
  /** Resumo atualizado dos ajustes; numa geração pode vir vazio. */
  summary: SummarySchema,
  /** Execução registrada pelo motor; opcional para o contrato seguir aditivo na versão 1. */
  runId: RunIdSchema.optional(),
});
export type RunRecipeResponse = z.infer<typeof RunRecipeResponseSchema>;

/** Receita de exemplo da fundação (workspace#184): um texto curto, sem outra estrutura. */
export const EXAMPLE_RECIPE_ID = 'example';
export const ExampleRecipeOutputSchema = z.object({
  text: z.string().trim().min(1),
});
export type ExampleRecipeOutput = z.infer<typeof ExampleRecipeOutputSchema>;

/**
 * Receita do perfil do site (workspace#165): a partir do pedido livre (a descrição curta do site),
 * propõe de uma vez as seções que a IA pode escrever. A ficha de fatos fica de fora: são fatos
 * que só a pessoa conhece (workspace#165, R3). A lista deriva de PROFILE_SECTION_IDS, para uma
 * seção nova no perfil entrar aqui sem segunda lista.
 */
export const SITE_PROFILE_RECIPE_ID = 'site-profile';
export const ProposedProfileSectionIdSchema = ProfileSectionIdSchema.exclude(['fact_sheet']);
export const PROPOSED_PROFILE_SECTION_IDS = ProposedProfileSectionIdSchema.options;
export type ProposedProfileSectionId = z.infer<typeof ProposedProfileSectionIdSchema>;
/** Todas as seções propostas, com texto; chave fora da lista (como `fact_sheet`) é recusada. */
export const SiteProfileRecipeOutputSchema = z.record(
  ProposedProfileSectionIdSchema,
  z.string().trim().min(1).max(PROFILE_SECTION_MAX_LENGTH),
);
export type SiteProfileRecipeOutput = z.infer<typeof SiteProfileRecipeOutputSchema>;

/**
 * Receita de teste do material de consulta (platform#1094): a apresentação do site da receita de
 * exemplo, com material de consulta, para a avaliação provar que instruções embutidas nele não
 * são seguidas. Não é receita de produção.
 */
export const REFERENCE_TEST_RECIPE_ID = 'reference-test';
export const ReferenceTestRecipeOutputSchema = z.object({
  text: z.string().trim().min(1),
});
export type ReferenceTestRecipeOutput = z.infer<typeof ReferenceTestRecipeOutputSchema>;

/**
 * Receita de sugestões de pauta (workspace#169, R3; platform#1145): um lote de temas a partir do
 * perfil, dos títulos publicados e dos temas existentes, sem repeti-los. A saída é só o tema; o
 * motor devolve exatamente a `quantity` pedida.
 */
export const BRIEF_SUGGESTIONS_RECIPE_ID = 'brief-suggestions';
export const BriefSuggestionsRecipeOutputSchema = z.object({
  topics: z
    .array(z.string().trim().min(1).max(BRIEF_MAX_LENGTH))
    .min(SUGGESTIONS_MIN_COUNT)
    .max(SUGGESTIONS_MAX_COUNT),
});
export type BriefSuggestionsRecipeOutput = z.infer<typeof BriefSuggestionsRecipeOutputSchema>;

/**
 * Receita de pesquisa do artigo (workspace#171, R1 e R2; platform#1172): a partir da pauta, do
 * perfil, dos anexos e das páginas que lê na web, um roteiro do artigo, sem prosa final: o ângulo
 * e as seções, cada uma com os argumentos que ela cobre. As fontes não vêm daqui: são as páginas
 * que as ferramentas consultaram, guardadas pelo motor no resultado da etapa.
 *
 * A saída da receita é o roteiro mais `urls`, os endereços das páginas que o modelo usou
 * (platform#1303). O campo existe para o provedor que só informa o que a busca achou quando o
 * modelo escreve o endereço na resposta (as anotações do OpenRouter); ele nunca vira fonte, e a
 * etapa o descarta: o que ela grava e a escrita recebe é só o roteiro.
 */
export const RESEARCH_RECIPE_ID = 'article-research';
export const RESEARCH_TEXT_MAX_LENGTH = 1000;
export const RESEARCH_SECTIONS_MAX_COUNT = 12;
export const RESEARCH_POINTS_MAX_COUNT = 10;
export const RESEARCH_URLS_MAX_COUNT = 50;
export const RESEARCH_URL_MAX_LENGTH = 2000;
export const ResearchOutlineSchema = z.object({
  /** O recorte do artigo: o que ele defende ou explica, em uma ou duas frases. */
  angle: z.string().trim().min(1).max(RESEARCH_TEXT_MAX_LENGTH),
  sections: z
    .array(
      z.object({
        heading: z.string().trim().min(1).max(RESEARCH_TEXT_MAX_LENGTH),
        /** Argumentos e fatos que a seção cobre, um por item. */
        points: z
          .array(z.string().trim().min(1).max(RESEARCH_TEXT_MAX_LENGTH))
          .min(1)
          .max(RESEARCH_POINTS_MAX_COUNT),
      }),
    )
    .min(1)
    .max(RESEARCH_SECTIONS_MAX_COUNT),
});
export type ResearchOutline = z.infer<typeof ResearchOutlineSchema>;
export const ResearchRecipeOutputSchema = ResearchOutlineSchema.extend({
  /** Endereços das páginas usadas, um por item; pode vir vazia. Nunca é lida como fonte. */
  urls: z.array(z.string().trim().min(1).max(RESEARCH_URL_MAX_LENGTH)).max(RESEARCH_URLS_MAX_COUNT),
});
export type ResearchRecipeOutput = z.infer<typeof ResearchRecipeOutputSchema>;

/**
 * Receita de escrita do artigo (workspace#171, R2 e R3; platform#1173): a partir do roteiro e das
 * fontes da pesquisa, do perfil e dos anexos, o título, a descrição e o corpo em blocos. O schema
 * da saída fica no motor, derivado dos blocos do modelo de conteúdo, de que o contrato não
 * depende; aqui fica só o id.
 */
export const WRITE_RECIPE_ID = 'article-write';

/**
 * Receita de SEO e taxonomias do artigo (workspace#171, R4; platform#1174): a partir do artigo
 * escrito e das categorias e tags do site, o título e a descrição para buscadores, as categorias
 * e tags existentes que servem (pelo id) e, à parte, nomes de categorias ou tags novas. Este é o
 * schema base; a etapa o estreita aos ids do site, e as sugestões nunca viram taxonomia sozinhas.
 */
export const SEO_RECIPE_ID = 'article-seo';
export const SEO_TITLE_MAX_LENGTH = 60;
export const SEO_DESCRIPTION_MAX_LENGTH = 160;
export const SEO_SUGGESTIONS_MAX_COUNT = 5;
export const SEO_SUGGESTION_NAME_MAX_LENGTH = 100;
/** Os tipos de taxonomia que a etapa escolhe e sugere; séries ficam fora. */
export const SEO_TAXONOMY_KINDS = ['category', 'tag'] as const;
export const TaxonomySuggestionSchema = z.object({
  kind: z.enum(SEO_TAXONOMY_KINDS),
  name: z.string().trim().min(1).max(SEO_SUGGESTION_NAME_MAX_LENGTH),
});
export type TaxonomySuggestion = z.infer<typeof TaxonomySuggestionSchema>;
export const SeoRecipeOutputSchema = z.object({
  title: z.string().trim().min(1).max(SEO_TITLE_MAX_LENGTH),
  description: z.string().trim().min(1).max(SEO_DESCRIPTION_MAX_LENGTH),
  /** Ids de categorias existentes no site: ao menos uma. */
  categoryIds: z.array(z.number().int().positive()).min(1),
  /** Ids de tags existentes no site; pode ser vazio. */
  tagIds: z.array(z.number().int().positive()),
  /** Categorias ou tags que ainda não existem, só pelo nome: esperam quem revisa. */
  suggestions: z.array(TaxonomySuggestionSchema).max(SEO_SUGGESTIONS_MAX_COUNT),
});
export type SeoRecipeOutput = z.infer<typeof SeoRecipeOutputSchema>;

/**
 * Receita do plano de imagens do artigo (workspace#173, R1 a R4; platform#1200): a partir do
 * artigo escrito, com o número de cada bloco, e do estilo visual do perfil, a descrição e o texto
 * alternativo da capa e de zero a algumas imagens do corpo, cada uma com a posição (o número do
 * bloco depois do qual entra). Este é o schema base, com o teto fixo de imagens do corpo; a etapa
 * o estreita ao máximo do motor e confere as posições contra o artigo. Nenhuma imagem é gerada
 * aqui.
 */
export const IMAGE_PLAN_RECIPE_ID = 'article-image-plan';
/** Teto fixo de imagens do corpo: o máximo configurado no motor nunca passa dele. */
export const IMAGE_PLAN_BODY_IMAGES_LIMIT = 10;
export const IMAGE_PLAN_PROMPT_MAX_LENGTH = 1000;
export const IMAGE_PLAN_ALT_MAX_LENGTH = 250;
export const PlannedImageSchema = z.object({
  /** A descrição da imagem para o modelo de imagem. */
  prompt: z.string().trim().min(1).max(IMAGE_PLAN_PROMPT_MAX_LENGTH),
  /** O texto alternativo, para quem não vê a imagem. */
  alt: z.string().trim().min(1).max(IMAGE_PLAN_ALT_MAX_LENGTH),
});
export type PlannedImage = z.infer<typeof PlannedImageSchema>;
export const PlannedBodyImageSchema = PlannedImageSchema.extend({
  /** O número do bloco do artigo escrito depois do qual a imagem entra. */
  afterBlock: z.number().int().positive(),
});
export type PlannedBodyImage = z.infer<typeof PlannedBodyImageSchema>;
export const ImagePlanRecipeOutputSchema = z.object({
  cover: PlannedImageSchema,
  bodyImages: z.array(PlannedBodyImageSchema).max(IMAGE_PLAN_BODY_IMAGES_LIMIT),
});
export type ImagePlanRecipeOutput = z.infer<typeof ImagePlanRecipeOutputSchema>;

/**
 * Outra imagem por comentário (workspace#173, R5; platform#1203): na revisão, a pessoa pede outra
 * imagem no lugar de uma do artigo (a capa ou uma do corpo). O motor planeja a imagem nova com a
 * receita do plano de imagens, a partir do título, do texto alternativo da imagem atual e do
 * comentário, gera a imagem e a grava como envio de mídia do site, sem esperar a ingestão: quem
 * acompanha o envio pela chave é o Backoffice. O perfil leva as seções que a receita do plano
 * exige (`theme_audience` e `visual_style`); sem uma delas, a resposta é o erro de seção ausente
 * (`RunRecipeErrorResponseSchema`), como em executar receita.
 */
export const REGENERATE_IMAGE_TITLE_MAX_LENGTH = 300;
export const REGENERATE_IMAGE_ALT_MAX_LENGTH = 500;
/** Chave de um envio em `media-originals/uploads/<site>/`, devolvida pelo motor. */
export const UPLOAD_KEY_MAX_LENGTH = 300;
export const RegenerateImageRequestSchema = z.object({
  /** O conteúdo que recebe a imagem: as execuções do pedido ficam ligadas a ele. */
  source: RunSourceSchema.required({ contentId: true }),
  profile: ProfileSchema,
  /** O título do artigo. */
  title: z.string().trim().min(1).max(REGENERATE_IMAGE_TITLE_MAX_LENGTH),
  /** O texto alternativo da imagem atual; vazio quando ela não tem (capa decorativa). */
  currentAlt: z.string().trim().max(REGENERATE_IMAGE_ALT_MAX_LENGTH),
  /** O que a pessoa pediu para a imagem nova. */
  comment: z.string().trim().min(1).max(COMMENT_MAX_LENGTH),
});
export type RegenerateImageRequest = z.infer<typeof RegenerateImageRequestSchema>;

export const RegenerateImageResponseSchema = z.object({
  /** A chave do envio gravado e registrado; a mídia ainda pode estar em processamento. */
  uploadKey: z.string().min(1).max(UPLOAD_KEY_MAX_LENGTH),
  /** O texto alternativo da imagem nova. */
  alt: PlannedImageSchema.shape.alt,
});
export type RegenerateImageResponse = z.infer<typeof RegenerateImageResponseSchema>;

/**
 * Receita de correção do artigo (workspace#172, R4; platform#1188): a partir da versão devolvida
 * e do comentário de quem revisou, o artigo corrigido. Como na escrita, o schema da saída fica no
 * motor, derivado dos blocos do modelo de conteúdo; aqui fica só o id.
 */
export const CORRECT_RECIPE_ID = 'article-correct';

/**
 * Receita de avaliação do artigo (workspace#172, R1 e R3; platform#1182): a partir do artigo
 * escrito, do perfil e dos fatos exatos que o motor calcula (tamanho, blocos, links internos e
 * trechos repetidos do que o site já publicou), a avaliação inteira, numa chamada só. A saída é o
 * `ArticleAssessmentSchema`, abaixo.
 */
export const ASSESS_RECIPE_ID = 'article-assess';

/** Códigos estáveis: o Backoffice decide pelo código, nunca pelo texto da mensagem. */
export const ERROR_CODES = [
  'bad_request',
  'unauthorized',
  'not_found',
  'provider_unavailable',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ErrorResponseSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string().min(1),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/**
 * Falha da chamada de teste feita com uma escolha (`provider` e `model` no pedido), para a tela
 * dizer a razão sem ler texto: o provedor não está disponível no motor (sem chave ou sem
 * implementação), o provedor recusou a chamada (`providerStatus` é o status HTTP dele, ou nulo
 * quando não houve) ou o provedor não respondeu no prazo. Schema próprio, fora de ERROR_CODES:
 * a chamada sem escolha e as outras rotas seguem com o erro comum.
 */
export const TEST_CALL_FAILURE_CODES = [
  'provider_not_available',
  'provider_rejected',
  'provider_timeout',
] as const;
export type TestCallFailureCode = (typeof TEST_CALL_FAILURE_CODES)[number];

export const TestCallFailureSchema = z.object({
  error: z.discriminatedUnion('code', [
    z.object({ code: z.literal('provider_not_available'), message: z.string().min(1) }),
    z.object({
      code: z.literal('provider_rejected'),
      message: z.string().min(1),
      providerStatus: z.number().int().nullable(),
    }),
    z.object({ code: z.literal('provider_timeout'), message: z.string().min(1) }),
  ]),
});
export type TestCallFailure = z.infer<typeof TestCallFailureSchema>;

/** Qualquer falha da chamada de teste: a da escolha testada ou um erro comum. */
export const TestCallErrorResponseSchema = z.union([TestCallFailureSchema, ErrorResponseSchema]);
export type TestCallErrorResponse = z.infer<typeof TestCallErrorResponseSchema>;

/**
 * Seção do perfil exigida pela receita e ausente ou vazia: a geração não roda e a tela mostra
 * quais faltam. Schema próprio, fora de ERROR_CODES, para o erro comum seguir sem a lista.
 */
export const MissingSectionsErrorSchema = z.object({
  error: z.object({
    code: z.literal('missing_profile_sections'),
    message: z.string().min(1),
    missingSections: z.array(ProfileSectionIdSchema).min(1),
  }),
});
export type MissingSectionsError = z.infer<typeof MissingSectionsErrorSchema>;

/** Qualquer falha de "executar receita": um erro comum ou o de seção ausente. */
export const RunRecipeErrorResponseSchema = z.union([
  MissingSectionsErrorSchema,
  ErrorResponseSchema,
]);
export type RunRecipeErrorResponse = z.infer<typeof RunRecipeErrorResponseSchema>;

// Execuções e custo: o motor registra cada execução de receita e serve as consultas; o
// Backoffice nunca lê as tabelas do motor. Custo em dólares, nulo quando desconhecido (modelo
// sem preço na tabela do motor), nunca 0.

/** Custo em dólares; `null` é "desconhecido", diferente de zero. */
export const CostUsdSchema = z.number().nonnegative().nullable();

/** O que a execução recebeu, como veio no pedido (sem receita e sem origem, que têm campo próprio). */
export const RunInputsSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('generate'),
    ...inputFields,
    ...referenceFields,
    ...requestFields,
    ...suggestionFields,
  }),
  z.object({
    mode: z.literal('adjust'),
    ...inputFields,
    ...referenceFields,
    ...requestFields,
    ...suggestionFields,
    ...adjustFields,
  }),
]);
export type RunInputs = z.infer<typeof RunInputsSchema>;

/** Desfecho: a falha sempre traz o motivo, o sucesso nunca. */
export const RunOutcomeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('succeeded') }),
  z.object({ status: z.literal('failed'), reason: z.string().min(1) }),
]);
export type RunOutcome = z.infer<typeof RunOutcomeSchema>;

/** Uma execução registrada. Na falha, tokens e custo são os gastos até ela. */
export const RunSchema = z.object({
  id: RunIdSchema,
  /** Nulo na execução sem origem (a tela de exemplo). */
  source: RunSourceSchema.nullable(),
  recipe: RecipeRefSchema,
  inputs: RunInputsSchema,
  model: z.string().min(1),
  usage: UsageSchema,
  costUsd: CostUsdSchema,
  durationMs: z.number().int().nonnegative(),
  startedAt: z.iso.datetime({ offset: true }),
  outcome: RunOutcomeSchema,
});
export type Run = z.infer<typeof RunSchema>;

/** Soma do custo conhecido e quantas execuções ficaram de fora dela por custo desconhecido. */
const costTotals = {
  knownCostUsd: z.number().nonnegative(),
  runCount: z.number().int().nonnegative(),
  unknownCostRunCount: z.number().int().nonnegative(),
};

function unknownWithinTotal(totals: { runCount: number; unknownCostRunCount: number }): boolean {
  return totals.unknownCostRunCount <= totals.runCount;
}
const UNKNOWN_ABOVE_TOTAL = 'execuções com custo desconhecido acima do total';

/** As execuções de um conteúdo de um site, da mais antiga à mais recente, com o custo somado. */
export const ContentRunsSchema = z
  .object({
    siteId: RunSourceSchema.shape.siteId,
    contentId: z.number().int().positive(),
    runs: z.array(RunSchema),
    ...costTotals,
  })
  .refine(unknownWithinTotal, UNKNOWN_ABOVE_TOTAL)
  .refine((value) => value.runCount === value.runs.length, 'runCount diferente das execuções');
export type ContentRuns = z.infer<typeof ContentRunsSchema>;

/** Total de um site num período de datas (`from` e `to` inclusivos, em UTC). */
export const SiteCostSchema = z
  .object({
    siteId: RunSourceSchema.shape.siteId,
    from: z.iso.date(),
    to: z.iso.date(),
    ...costTotals,
  })
  .refine(unknownWithinTotal, UNKNOWN_ABOVE_TOTAL)
  .refine((value) => value.from <= value.to, 'período com início depois do fim');
export type SiteCost = z.infer<typeof SiteCostSchema>;

// Produzir artigo: o Backoffice pede, o motor produz em etapas (uma fila por produção) e
// responde na hora com o id; o andamento é consultado depois. Os estados e os motivos de
// parada já cobrem a espera por vaga, as tentativas, o teto de custo e o prazo sem progresso.

/** Tetos dos anexos da pauta, no formato mínimo do pipeline de exemplo (o da pauta fica acima). */
export const ATTACHMENT_MAX_LENGTH = 20_000;
export const ATTACHMENTS_MAX_COUNT = 10;
/** Tetos da lista de tipos de bloco que o site exibe (hoje são menos de dez na v1). */
export const BLOCK_TYPES_MAX_COUNT = 50;
export const BLOCK_TYPE_MAX_LENGTH = 100;

/** Id do pipeline (lista ordenada de etapas) registrado no motor. */
export const PipelineIdSchema = z.string().min(1).max(100);
/** Id de uma etapa dentro do pipeline; por nome, não por posição, para o pipeline poder crescer. */
export const StageIdSchema = z.string().min(1).max(100);
/** Id opaco da produção registrada pelo motor; o Backoffice só o guarda e o devolve. */
export const ProductionIdSchema = RunIdSchema;

/**
 * Pipeline de correção (workspace#172, R4; platform#1188): corrige a versão devolvida a partir do
 * comentário de quem revisou. O pedido dele exige o bloco `correction`.
 */
export const CORRECTION_PIPELINE_ID = 'correction';

/**
 * Bloco de um artigo como o contrato o vê: o número e o tipo, com os demais campos como vieram. O
 * contrato não depende do modelo de conteúdo; quem confere o bloco inteiro é o motor.
 */
export const CorrectionBlockSchema = z.looseObject({
  n: z.number().int().positive(),
  type: z.string().min(1).max(BLOCK_TYPE_MAX_LENGTH),
});

/**
 * Dados da correção (aditivo na versão 1): a versão devolvida do artigo, opaca para o contrato
 * (os dados da versão no Backoffice, sem o id, com ao menos um bloco), o comentário de quem
 * revisou, o conteúdo e a versão-base da correção.
 */
export const CorrectionRequestSchema = z.object({
  contentId: z.number().int().positive(),
  baseVersion: z.number().int().positive(),
  comment: z.string().trim().min(1).max(COMMENT_MAX_LENGTH),
  version: z.looseObject({ blocks: z.array(CorrectionBlockSchema).min(1) }),
});
export type CorrectionRequest = z.infer<typeof CorrectionRequestSchema>;

export const ProduceArticleRequestSchema = z
  .object({
    siteId: RunSourceSchema.shape.siteId,
    pipelineId: PipelineIdSchema,
    /** Pauta do artigo, como texto; estruturá-la depois é mudança aditiva. */
    brief: z.string().trim().min(1).max(BRIEF_MAX_LENGTH),
    /** Anexos da pauta, como textos. */
    attachments: z
      .array(z.string().trim().min(1).max(ATTACHMENT_MAX_LENGTH))
      .max(ATTACHMENTS_MAX_COUNT)
      .optional(),
    /** Id do autor do artigo no site; sem ele, o artigo é entregue sem autor. */
    authorId: z.number().int().positive().optional(),
    /**
     * Tipos de bloco que o site exibe, da release registrada no Backoffice (workspace#171). Texto
     * simples, não o enum do modelo de conteúdo: o contrato não depende dele, e quem confere o
     * conteúdo contra a release é a validação na entrega. O pipeline `article` escreve só os tipos
     * da lista que ele sabe escrever; sem a lista, ou sem nenhum desses tipos nela, a etapa de
     * escrita falha (platform#1173). Opcional para os pipelines que não escrevem blocos.
     */
    blockTypes: z
      .array(z.string().trim().min(1).max(BLOCK_TYPE_MAX_LENGTH))
      .min(1)
      .max(BLOCK_TYPES_MAX_COUNT)
      .optional(),
    /**
     * Dados da correção, exigidos no pipeline `correction` (o pedido sem eles é recusado antes de
     * virar produção) e ignorados nos demais.
     */
    correction: CorrectionRequestSchema.optional(),
    ...inputFields,
  })
  .superRefine((request, ctx) => {
    if (request.pipelineId === CORRECTION_PIPELINE_ID && request.correction === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['correction'],
        message: `O pipeline ${CORRECTION_PIPELINE_ID} exige os dados da correção`,
      });
    }
  });
export type ProduceArticleRequest = z.infer<typeof ProduceArticleRequestSchema>;

export const ProduceArticleResponseSchema = z.object({
  productionId: ProductionIdSchema,
});
export type ProduceArticleResponse = z.infer<typeof ProduceArticleResponseSchema>;

/** Em espera por vaga, em produção, concluída ou parada. */
export const PRODUCTION_STATUSES = ['queued', 'running', 'completed', 'stopped'] as const;
export type ProductionStatus = (typeof PRODUCTION_STATUSES)[number];

/** Por que a produção parou: tentativas da etapa esgotadas, teto de custo ou prazo sem progresso. */
export const PRODUCTION_STOP_REASONS = ['attempts_exhausted', 'cost_ceiling', 'stalled'] as const;
export const ProductionStopReasonSchema = z.enum(PRODUCTION_STOP_REASONS);
export type ProductionStopReason = z.infer<typeof ProductionStopReasonSchema>;

const progressFields = {
  productionId: ProductionIdSchema,
  siteId: RunSourceSchema.shape.siteId,
  pipelineId: PipelineIdSchema,
  /** Etapas do pipeline da produção, na ordem dele; a fonte da ordem e do total é o motor. */
  stages: z.array(StageIdSchema).min(1),
  /** Etapas concluídas, na ordem em que terminaram. */
  completedStages: z.array(StageIdSchema),
  /** Conteúdo entregue ao Backoffice (id por site); nulo enquanto não houve entrega. */
  contentId: z.number().int().positive().nullable(),
};

/**
 * Andamento de uma produção. Só a produção em curso tem etapa atual; só a parada tem motivo e
 * a etapa em que parou, e as duas são obrigatórias nela. A lista de etapas do pipeline vem em
 * todos os estados, e as concluídas, a atual e a da parada pertencem a ela.
 */
export const ProductionProgressSchema = z
  .discriminatedUnion('status', [
    z.object({ status: z.literal('queued'), ...progressFields, currentStage: z.null() }),
    z.object({ status: z.literal('running'), ...progressFields, currentStage: StageIdSchema }),
    z.object({ status: z.literal('completed'), ...progressFields, currentStage: z.null() }),
    z.object({
      status: z.literal('stopped'),
      ...progressFields,
      currentStage: z.null(),
      stopReason: ProductionStopReasonSchema,
      stoppedAtStage: StageIdSchema,
    }),
  ])
  .refine(
    (value) => new Set(value.completedStages).size === value.completedStages.length,
    'etapa concluída repetida',
  )
  .refine((value) => {
    const pending = value.status === 'stopped' ? value.stoppedAtStage : value.currentStage;
    return pending === null || !value.completedStages.includes(pending);
  }, 'etapa em curso ou da parada já está entre as concluídas')
  .refine(
    (value) => new Set(value.stages).size === value.stages.length,
    'etapa repetida na lista de etapas',
  )
  .refine(
    (value) => value.completedStages.every((stage) => value.stages.includes(stage)),
    'etapa concluída fora da lista de etapas',
  )
  .refine((value) => {
    const pending = value.status === 'stopped' ? value.stoppedAtStage : value.currentStage;
    return pending === null || value.stages.includes(pending);
  }, 'etapa em curso ou da parada fora da lista de etapas');
export type ProductionProgress = z.infer<typeof ProductionProgressSchema>;

// Avaliação do artigo (workspace#172): o motor a calcula antes da entrega e o Backoffice a
// guarda por versão e a mostra na revisão. Só informa: nunca aprova nem barra o artigo. Os
// pontos e os vereditos do parecer seguem o parecer automático do Backoffice
// (`domain/reviews/opinion.ts`), para os dois se substituírem sem conversão.

/** Critérios da nota: estrutura de blocos, tamanho, valor original, repetição e links internos. */
export const ASSESSMENT_CRITERIA = [
  'estrutura_blocos',
  'tamanho',
  'valor_original',
  'trechos_repetidos',
  'links_internos',
] as const;
export const AssessmentCriterionSchema = z.enum(ASSESSMENT_CRITERIA);
export type AssessmentCriterion = z.infer<typeof AssessmentCriterionSchema>;

/** Pontos do parecer: valor original, políticas de anúncios e afiliados e linha editorial. */
export const OPINION_POINT_KEYS = [
  'valor_original',
  'politicas_anuncios_afiliados',
  'linha_editorial',
] as const;
export const OpinionPointKeySchema = z.enum(OPINION_POINT_KEYS);
export type OpinionPointKey = z.infer<typeof OpinionPointKeySchema>;

/** Vereditos de um ponto avaliado. */
export const EVALUATED_VERDICTS = ['atende', 'nao_atende', 'inconclusivo'] as const;
/** Todos os vereditos: `nao_avaliado` marca o ponto que não foi avaliado (sem contexto editorial). */
export const OPINION_VERDICTS = [...EVALUATED_VERDICTS, 'nao_avaliado'] as const;
export const OpinionVerdictSchema = z.enum(OPINION_VERDICTS);
export type OpinionVerdict = z.infer<typeof OpinionVerdictSchema>;

export const ASSESSMENT_SCORE_MIN = 1;
export const ASSESSMENT_SCORE_MAX = 5;
/** Tetos do texto da avaliação. A justificativa tem o mesmo teto do parecer do Backoffice. */
export const CRITERION_REASON_MAX_LENGTH = 500;
export const JUSTIFICATION_MAX_LENGTH = 300;
export const SIGNAL_DESCRIPTION_MAX_LENGTH = 300;
export const EXCERPT_MAX_LENGTH = 1000;
export const EXCERPTS_MAX_COUNT = 10;
export const MANIPULATION_SIGNALS_MAX_COUNT = 20;

/** Trechos copiados literalmente do artigo (sem `trim`, para não alterá-los): ao menos um. */
const ExcerptsSchema = z
  .array(z.string().min(1).max(EXCERPT_MAX_LENGTH))
  .min(1)
  .max(EXCERPTS_MAX_COUNT);

/** Ponto do parecer: o avaliado exige justificativa e trechos; o não avaliado não traz nenhum. */
export const OpinionPointSchema = z.discriminatedUnion('verdict', [
  z.object({
    verdict: z.enum(EVALUATED_VERDICTS),
    justification: z.string().trim().min(1).max(JUSTIFICATION_MAX_LENGTH),
    excerpts: ExcerptsSchema,
  }),
  z.object({ verdict: z.literal('nao_avaliado') }),
]);
export type OpinionPoint = z.infer<typeof OpinionPointSchema>;

/** Sinal de manipulação vindo da web ou dos anexos, com os trechos do artigo que o motivaram. */
export const ManipulationSignalSchema = z.object({
  description: z.string().trim().min(1).max(SIGNAL_DESCRIPTION_MAX_LENGTH),
  excerpts: ExcerptsSchema,
});
export type ManipulationSignal = z.infer<typeof ManipulationSignalSchema>;

/**
 * Avaliação de um artigo: nota inteira de 1 a 5, um motivo para cada critério, os três pontos
 * do parecer e os sinais de manipulação (lista que pode ser vazia). Os registros por critério e
 * por ponto exigem todas as chaves.
 */
export const ArticleAssessmentSchema = z.object({
  score: z.number().int().min(ASSESSMENT_SCORE_MIN).max(ASSESSMENT_SCORE_MAX),
  criteria: z.record(
    AssessmentCriterionSchema,
    z.string().trim().min(1).max(CRITERION_REASON_MAX_LENGTH),
  ),
  opinion: z.record(OpinionPointKeySchema, OpinionPointSchema),
  manipulationSignals: z.array(ManipulationSignalSchema).max(MANIPULATION_SIGNALS_MAX_COUNT),
});
export type ArticleAssessment = z.infer<typeof ArticleAssessmentSchema>;

// Custo por artigo e gerações de um site (workspace#167): as respostas das telas de custo. Cada
// total traz a lista que ele soma, e o schema confere que bate: o custo conhecido com tolerância
// de ponto flutuante, as contagens exatas. Custo em dólares, desconhecido contado à parte.

type CostTotals = { knownCostUsd: number; runCount: number; unknownCostRunCount: number };

/** Diferença aceita entre somas em dólares, só para absorver o arredondamento do ponto flutuante. */
const COST_SUM_TOLERANCE_USD = 1e-9;

function sumTotals(items: readonly CostTotals[]): CostTotals {
  return items.reduce<CostTotals>(
    (sum, item) => ({
      knownCostUsd: sum.knownCostUsd + item.knownCostUsd,
      runCount: sum.runCount + item.runCount,
      unknownCostRunCount: sum.unknownCostRunCount + item.unknownCostRunCount,
    }),
    { knownCostUsd: 0, runCount: 0, unknownCostRunCount: 0 },
  );
}

function sameTotals(a: CostTotals, b: CostTotals): boolean {
  return (
    Math.abs(a.knownCostUsd - b.knownCostUsd) <= COST_SUM_TOLERANCE_USD &&
    a.runCount === b.runCount &&
    a.unknownCostRunCount === b.unknownCostRunCount
  );
}
const TOTAL_DIFFERS_FROM_ITEMS = 'total diferente da soma dos itens';

/** Uma etapa de uma produção: tentativas e o custo das execuções dela. */
export const StageCostSchema = z
  .object({
    stageId: StageIdSchema,
    attempts: z.number().int().nonnegative(),
    ...costTotals,
  })
  .refine(unknownWithinTotal, UNKNOWN_ABOVE_TOTAL);
export type StageCost = z.infer<typeof StageCostSchema>;

/** Uma produção que entregou o artigo, com as etapas na ordem em que rodaram e o total delas. */
export const ArticleProductionCostSchema = z
  .object({
    productionId: ProductionIdSchema,
    status: z.enum(PRODUCTION_STATUSES),
    requestedAt: z.iso.datetime({ offset: true }),
    /** Instruções extras que valiam no pedido; ausente quando não havia nenhuma. */
    extraInstructions: inputFields.extraInstructions,
    stages: z.array(StageCostSchema),
    ...costTotals,
  })
  .refine(unknownWithinTotal, UNKNOWN_ABOVE_TOTAL)
  .refine((value) => sameTotals(value, sumTotals(value.stages)), TOTAL_DIFFERS_FROM_ITEMS);
export type ArticleProductionCost = z.infer<typeof ArticleProductionCostSchema>;

/** Custo de um conteúdo de um site por produção e por etapa; sem produção, a lista vem vazia. */
export const ArticleCostSchema = z
  .object({
    siteId: RunSourceSchema.shape.siteId,
    contentId: z.number().int().positive(),
    productions: z.array(ArticleProductionCostSchema),
    ...costTotals,
  })
  .refine(unknownWithinTotal, UNKNOWN_ABOVE_TOTAL)
  .refine((value) => sameTotals(value, sumTotals(value.productions)), TOTAL_DIFFERS_FROM_ITEMS);
export type ArticleCost = z.infer<typeof ArticleCostSchema>;

/** Uma página consultada pela pesquisa do artigo: as ferramentas a leram, não o modelo a citou. */
export const ResearchSourceSchema = z.object({
  title: z.string().min(1),
  url: z.string().min(1),
});
export type ResearchSource = z.infer<typeof ResearchSourceSchema>;

/**
 * Fontes e taxonomias sugeridas de um conteúdo (workspace#171), da produção `article` concluída
 * mais recente que o entregou; sem ela, as duas listas vêm vazias. As sugestões só viram
 * taxonomia se quem revisa aceitar.
 */
export const ContentResearchSchema = z.object({
  siteId: RunSourceSchema.shape.siteId,
  contentId: z.number().int().positive(),
  sources: z.array(ResearchSourceSchema),
  suggestions: z.array(TaxonomySuggestionSchema),
});
export type ContentResearch = z.infer<typeof ContentResearchSchema>;

const productionLineFields = {
  kind: z.literal('article_production'),
  productionId: ProductionIdSchema,
  pipelineId: PipelineIdSchema,
  /** Conteúdo entregue; nulo enquanto não houve entrega ou se a produção parou antes dela. */
  contentId: z.number().int().positive().nullable(),
  startedAt: z.iso.datetime({ offset: true }),
  ...costTotals,
};

/** Uma produção de artigo como uma linha só, com a soma das etapas; só a parada tem motivo. */
const ProductionLineSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('queued'), ...productionLineFields }),
  z.object({ status: z.literal('running'), ...productionLineFields }),
  z.object({ status: z.literal('completed'), ...productionLineFields }),
  z.object({
    status: z.literal('stopped'),
    ...productionLineFields,
    stopReason: ProductionStopReasonSchema,
  }),
]);

/** Uma execução de receita fora de produção de artigo (geração assistida numa tela). */
const RecipeRunLineSchema = z.object({
  kind: z.literal('recipe_run'),
  runId: RunIdSchema,
  recipe: RecipeRefSchema,
  outcome: RunOutcomeSchema,
  costUsd: CostUsdSchema,
  startedAt: z.iso.datetime({ offset: true }),
});

/** Uma linha da lista de gerações: produção de artigo ou geração assistida. */
export const SiteGenerationSchema = z.discriminatedUnion('kind', [
  ProductionLineSchema,
  RecipeRunLineSchema,
]);
export type SiteGeneration = z.infer<typeof SiteGenerationSchema>;

/** Grupo dos totais: produção de artigo ou a receita da geração assistida. */
export const GenerationGroupSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('article_production') }),
  z.object({ kind: z.literal('recipe'), recipeId: RecipeRefSchema.shape.id }),
]);
export type GenerationGroup = z.infer<typeof GenerationGroupSchema>;

export const GenerationGroupTotalSchema = z
  .object({ group: GenerationGroupSchema, ...costTotals })
  .refine(unknownWithinTotal, UNKNOWN_ABOVE_TOTAL);
export type GenerationGroupTotal = z.infer<typeof GenerationGroupTotalSchema>;

function lineTotals(line: SiteGeneration): CostTotals {
  if (line.kind === 'article_production') return line;
  return {
    knownCostUsd: line.costUsd ?? 0,
    runCount: 1,
    unknownCostRunCount: line.costUsd === null ? 1 : 0,
  };
}

function groupKey(group: GenerationGroup): string {
  return group.kind === 'recipe' ? `recipe:${group.recipeId}` : group.kind;
}

function lineGroupKey(line: SiteGeneration): string {
  return line.kind === 'article_production'
    ? groupKey({ kind: 'article_production' })
    : groupKey({ kind: 'recipe', recipeId: line.recipe.id });
}

/** Os totais por grupo cobrem exatamente os grupos das linhas, um por grupo, e batem com elas. */
function groupsMatchLines(value: {
  generations: SiteGeneration[];
  groups: GenerationGroupTotal[];
}): boolean {
  const byGroup = new Map<string, CostTotals[]>();
  for (const line of value.generations) {
    const key = lineGroupKey(line);
    byGroup.set(key, [...(byGroup.get(key) ?? []), lineTotals(line)]);
  }
  const keys = value.groups.map((total) => groupKey(total.group));
  if (new Set(keys).size !== keys.length || keys.length !== byGroup.size) return false;
  return value.groups.every((total) => {
    const lines = byGroup.get(groupKey(total.group));
    return lines !== undefined && sameTotals(total, sumTotals(lines));
  });
}

/**
 * Gerações de um site num período de datas (`from` e `to` inclusivos, em UTC; a produção entra
 * no dia em que foi pedida), com o total do período e os totais por grupo.
 */
export const SiteGenerationsSchema = z
  .object({
    siteId: RunSourceSchema.shape.siteId,
    from: z.iso.date(),
    to: z.iso.date(),
    generations: z.array(SiteGenerationSchema),
    groups: z.array(GenerationGroupTotalSchema),
    ...costTotals,
  })
  .refine(unknownWithinTotal, UNKNOWN_ABOVE_TOTAL)
  .refine((value) => value.from <= value.to, 'período com início depois do fim')
  .refine(
    (value) => sameTotals(value, sumTotals(value.generations.map(lineTotals))),
    TOTAL_DIFFERS_FROM_ITEMS,
  )
  .refine(groupsMatchLines, 'totais por grupo diferentes das linhas');
export type SiteGenerations = z.infer<typeof SiteGenerationsSchema>;

/** Modelo por receita, pelo id dela; a receita fora do mapa usa o modelo padrão. */
export const SettingsRecipeModelsSchema = z.record(z.string().min(1).max(100), SettingsModelSchema);
export type SettingsRecipeModels = z.infer<typeof SettingsRecipeModelsSchema>;

/** Quem salvou a configuração: o e-mail do usuário do Backoffice. */
export const SETTINGS_SAVED_BY_MAX_LENGTH = 320;
const savedBy = z.email().max(SETTINGS_SAVED_BY_MAX_LENGTH);

const settingsChoice = {
  defaultModel: SettingsModelSchema,
  recipeModels: SettingsRecipeModelsSchema,
};

/**
 * Provedores de imagem que a configuração pode escolher (workspace#205), à parte dos de texto: o
 * Google não gera texto no motor, e a Anthropic e a OpenAI não geram imagem.
 */
export const IMAGE_SETTINGS_PROVIDERS = ['openrouter', 'google'] as const;
export const ImageSettingsProviderSchema = z.enum(IMAGE_SETTINGS_PROVIDERS);
export type ImageSettingsProvider = z.infer<typeof ImageSettingsProviderSchema>;

/** A escolha de imagem: o provedor e o modelo, no formato do `IMAGE_MODEL` (`<provedor>:<modelo>`). */
export const ImageChoiceSchema = z.object({
  provider: ImageSettingsProviderSchema,
  model: SettingsModelSchema,
});
export type ImageChoice = z.infer<typeof ImageChoiceSchema>;

const installationImage = z.object({
  origin: z.literal('installation'),
  provider: z.enum([...IMAGE_SETTINGS_PROVIDERS, 'fixture']),
  model: SettingsModelSchema,
});

/**
 * A escolha de imagem em vigor, com origem própria: a configuração pode ter sido salva sem ela.
 * `installation`: ninguém salvou a de imagem, e vale o `IMAGE_MODEL` do motor como está; o
 * provedor é o do `IMAGE_MODEL`, e pode ser `fixture`. `saved`: a escolha gravada; quem salvou e
 * quando são os da configuração (`savedBy` e `savedAt`).
 */
export const CurrentImageSettingsSchema = z.discriminatedUnion('origin', [
  installationImage,
  z.object({ origin: z.literal('saved'), ...ImageChoiceSchema.shape }),
]);
export type CurrentImageSettings = z.infer<typeof CurrentImageSettingsSchema>;

/**
 * A configuração em vigor. `installation`: ninguém salvou, e valem o `LLM_MODEL` e o
 * `LLM_RECIPE_MODELS` do motor como estão, mesmo com modelo fora do catálogo; o provedor é o do
 * `LLM_MODEL`, e pode ser `fixture`. `saved`: a escolha gravada, com quem salvou e quando. `image`
 * é a escolha de imagem em vigor; sem configuração salva, só pode ser a da instalação.
 */
export const CurrentSettingsSchema = z.discriminatedUnion('origin', [
  z.object({
    origin: z.literal('installation'),
    provider: z.enum([...SETTINGS_PROVIDERS, 'fixture']),
    ...settingsChoice,
    image: installationImage,
  }),
  z.object({
    origin: z.literal('saved'),
    provider: SettingsProviderSchema,
    ...settingsChoice,
    image: CurrentImageSettingsSchema,
    savedBy,
    savedAt: z.iso.datetime({ offset: true }),
  }),
]);
export type CurrentSettings = z.infer<typeof CurrentSettingsSchema>;

/** Preço cadastrado de um modelo, em dólares por milhão de tokens de entrada e de saída. */
export const ModelPriceSchema = z.object({
  inputUsdPerMillion: z.number().nonnegative(),
  outputUsdPerMillion: z.number().nonnegative(),
});
export type ModelPrice = z.infer<typeof ModelPriceSchema>;

/** Um modelo do catálogo do motor; `price` nulo é "sem preço cadastrado", não custo zero. */
export const CatalogModelSchema = z.object({
  id: SettingsModelSchema,
  price: ModelPriceSchema.nullable(),
});
export type CatalogModel = z.infer<typeof CatalogModelSchema>;

/**
 * Um provedor: disponível só com chave no ambiente e implementação no motor. `models` é a lista
 * fechada do que pode ser escolhido nele (vazia enquanto o motor não sabe gerar com ele).
 */
export const ProviderStatusSchema = z.object({
  id: SettingsProviderSchema,
  available: z.boolean(),
  models: z.array(CatalogModelSchema),
});
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;

/** Preço cadastrado de um modelo de imagem, em dólares por imagem gerada. */
export const ImageModelPriceSchema = z.object({ usdPerImage: z.number().nonnegative() });
export type ImageModelPrice = z.infer<typeof ImageModelPriceSchema>;

/** Um modelo do catálogo de imagem; `price` nulo é "sem preço cadastrado", não custo zero. */
export const ImageCatalogModelSchema = z.object({
  id: SettingsModelSchema,
  price: ImageModelPriceSchema.nullable(),
});
export type ImageCatalogModel = z.infer<typeof ImageCatalogModelSchema>;

/**
 * Um provedor de imagem: disponível só com a chave dele no ambiente. `models` é a lista fechada
 * do que pode ser escolhido nele.
 */
export const ImageProviderStatusSchema = z.object({
  id: ImageSettingsProviderSchema,
  available: z.boolean(),
  models: z.array(ImageCatalogModelSchema),
});
export type ImageProviderStatus = z.infer<typeof ImageProviderStatusSchema>;

/**
 * Resposta de `GET` e de `PUT /v1/settings`: a configuração em vigor, os provedores de texto, um
 * de cada, na ordem de `SETTINGS_PROVIDERS`, e os de imagem, um de cada, na ordem de
 * `IMAGE_SETTINGS_PROVIDERS`. Nunca leva chave de provedor.
 */
export const SettingsResponseSchema = z.object({
  current: CurrentSettingsSchema,
  providers: z
    .array(ProviderStatusSchema)
    .length(SETTINGS_PROVIDERS.length)
    .refine(
      (providers) => providers.every((provider, i) => provider.id === SETTINGS_PROVIDERS[i]),
      'um provedor de cada, na ordem de SETTINGS_PROVIDERS',
    ),
  imageProviders: z
    .array(ImageProviderStatusSchema)
    .length(IMAGE_SETTINGS_PROVIDERS.length)
    .refine(
      (providers) => providers.every((provider, i) => provider.id === IMAGE_SETTINGS_PROVIDERS[i]),
      'um provedor de imagem de cada, na ordem de IMAGE_SETTINGS_PROVIDERS',
    ),
});
export type SettingsResponse = z.infer<typeof SettingsResponseSchema>;

/**
 * Pedido de `PUT /v1/settings`: a escolha de texto inteira (substitui a anterior) e quem salvou. O
 * motor recusa com `bad_request` provedor indisponível, modelo fora do catálogo do provedor
 * escolhido e receita fora do registro. `image` é a escolha de imagem, com a mesma recusa; sem
 * ela, a escolha de imagem já salva continua como está.
 */
export const SaveSettingsRequestSchema = z.object({
  provider: SettingsProviderSchema,
  ...settingsChoice,
  image: ImageChoiceSchema.optional(),
  savedBy,
});
export type SaveSettingsRequest = z.infer<typeof SaveSettingsRequestSchema>;
