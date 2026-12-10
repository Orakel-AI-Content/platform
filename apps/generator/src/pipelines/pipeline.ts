// Pipeline (workspace#186, platform#1067): a lista ordenada de etapas que produz um artigo. Cada
// etapa roda num job da fila do motor e devolve um resultado em JSON, gravado em
// generator.production_steps; a seguinte recebe o pedido da produção e os resultados das
// anteriores. A etapa não fala com o banco nem com o LLM direto: a chamada paga passa pelo
// `callRecipe` do contexto, já registrada em generator.executions e ligada à etapa; a leitura da
// web, pelo `callRecipeWithWeb`, só com as ferramentas de buscar e ler; a imagem, pelo
// `generateImage`, também registrada e ligada à etapa; a guarda da imagem como mídia do site, pelo
// `storeImage`, presa ao site do pedido; a leitura do publicado, pelo `readPublished`, já presa ao
// site do pedido; a entrega do artigo, pelo `deliver`, presa ao site e à chave de entrega da
// produção; a entrega da versão corrigida, pelo `deliverVersion`, presa ao site, ao conteúdo e à
// versão-base do pedido de correção.
import type { ReadSnapshot } from '@orakel/content-client/v1';
import type {
  ArticleAssessment,
  ProduceArticleRequest,
  ProfileSectionId,
} from '@orakel/generator-contract';
import type { DeliveredContent } from '../backoffice/contents.ts';
import type { GeneratedImage, ImageOptions } from '../llm/image.ts';
import type { ConsultedPage } from '../llm/search.ts';
import type { RecipePrompt } from '../recipes/prompt.ts';
import type { Recipe } from '../recipes/recipe.ts';

/** Resultado de uma etapa: objeto JSON, gravado como veio. */
export type StageResult = Readonly<Record<string, unknown>>;

/** O que a leitura externa devolve à etapa: a saída da receita e as páginas consultadas. */
export type WebRead<Output> = {
  readonly output: Output;
  readonly pages: readonly ConsultedPage[];
};

export type StageContext = {
  /** Id da produção: estável entre as tentativas (ex.: para derivar o slug do artigo). */
  readonly productionId: number;
  /** O pedido da produção, como o Backoffice o mandou (já validado pelo contrato). */
  readonly request: ProduceArticleRequest;
  /** Resultados das etapas anteriores, pelo id da etapa. */
  readonly previous: Readonly<Record<string, StageResult>>;
  /** Máximo de imagens no corpo do artigo (ARTICLE_BODY_IMAGES_MAX), o mesmo para todo site. */
  readonly bodyImagesMax: number;
  /**
   * Chamada paga a uma receita: abre a execução ligada à etapa, chama o LLM e fecha a execução.
   * Devolve a saída no formato da receita; falha (registro, provedor, saída) vira exceção, e a
   * etapa não conclui.
   */
  readonly callRecipe: <Output>(recipe: Recipe<Output>, prompt: RecipePrompt) => Promise<Output>;
  /**
   * Leitura externa (platform#1090): a mesma chamada paga, com o modelo podendo buscar e ler
   * páginas da web — e nada além disso. As ferramentas são as da busca do provedor do modelo
   * (llm/search.ts), fixas; quem chama não passa ferramenta. O custo das buscas entra na execução.
   * Devolve a saída e as páginas que as ferramentas de fato buscaram ou leram, sem repetição
   * (platform#1171) — nunca as que o modelo cita no texto.
   */
  readonly callRecipeWithWeb: <Output>(
    recipe: Recipe<Output>,
    prompt: RecipePrompt,
  ) => Promise<WebRead<Output>>;
  /**
   * Chamada paga de imagem (platform#1195): abre a execução ligada à etapa, pede a imagem ao
   * provedor do IMAGE_MODEL e fecha a execução, com o custo por imagem — que entra no teto de
   * custo da produção como o das receitas. Devolve os bytes e o tipo do arquivo; falha (registro,
   * provedor, prazo) vira StageError, que a etapa pode tratar para seguir sem a imagem. A
   * proporção é opcional (platform#1218), numa lista fechada do motor; sem ela, a padrão do
   * modelo. O preço por imagem é o mesmo em qualquer proporção.
   */
  readonly generateImage: (prompt: string, options?: ImageOptions) => Promise<GeneratedImage>;
  /**
   * Guarda uma imagem gerada como mídia do site do pedido (platform#1199): grava o arquivo no
   * prefixo de envios do armazenamento, registra o envio no Backoffice (rota interna de envios) e
   * espera a ingestão, devolvendo o id da mídia pronta. A etapa não escolhe o site nem vê as
   * credenciais; tipo de imagem não aceito, envio recusado, Backoffice ou armazenamento fora do ar
   * e prazo estourado viram StageError, que a etapa pode tratar para seguir sem a imagem.
   */
  readonly storeImage: (image: GeneratedImage) => Promise<{ mediaId: number }>;
  /**
   * Snapshot publicado do site do pedido, pela API de exportação do Backoffice (só leitura). A
   * etapa não escolhe o site nem vê a credencial; Backoffice fora do ar vira StageError.
   */
  readonly readPublished: () => Promise<ReadSnapshot>;
  /**
   * Entrega o artigo ao Backoffice, que o cria "em revisão" (rota interna de conteúdos), e devolve
   * o id do conteúdo no site. A etapa não escolhe o site nem a chave de entrega (a da produção,
   * a mesma em toda tentativa) e não vê a credencial; recusa ou Backoffice fora do ar viram
   * StageError. A etapa que entrega devolve `{ contentId }`: na última etapa, ele vira o
   * `contentId` da produção concluída. A avaliação (platform#1184) é opcional: quando vem, vai
   * no mesmo pedido, ao lado do conteúdo, e o Backoffice a guarda na versão criada.
   */
  readonly deliver: (
    content: DeliveredContent,
    assessment?: ArticleAssessment,
  ) => Promise<{ id: number }>;
  /**
   * Entrega a versão corrigida ao Backoffice (platform#1189), que grava a versão seguinte do
   * conteúdo devolvido "em revisão", com a avaliação (rota interna de versões), e devolve o id do
   * conteúdo no site. A etapa não escolhe o site, o conteúdo nem a versão-base (os do bloco
   * `correction` do pedido; sem ele, StageError) e não vê a credencial. Se o editor já mexeu no
   * artigo, a recusa traz o motivo de versão-base desatualizada; recusa ou Backoffice fora do ar
   * viram StageError. A etapa que entrega devolve `{ contentId }`, como a do `deliver`.
   */
  readonly deliverVersion: (version: {
    readonly content: DeliveredContent;
    readonly assessment: ArticleAssessment;
  }) => Promise<{ id: number }>;
};

export type Stage = {
  /** Id estável da etapa (StageIdSchema do contrato), único no pipeline. */
  readonly id: string;
  readonly run: (context: StageContext) => Promise<StageResult>;
};

export type Pipeline = {
  /** Id do pipeline (PipelineIdSchema do contrato), o `pipelineId` do pedido. */
  readonly id: string;
  /** Etapas na ordem em que rodam; ao menos uma. */
  readonly stages: readonly Stage[];
  /**
   * Seções do perfil sem as quais o pipeline não conclui (platform#1305): o início da produção
   * recusa o pedido que não as tem, antes de gravar a produção. Sem o campo, nada é conferido
   * no início e cada etapa responde pelo que exige.
   */
  readonly requiredSections?: readonly ProfileSectionId[];
};

/** Erro de uma etapa: a etapa não conclui e o job falha (o Graphile tenta de novo). */
export class StageError extends Error {
  override name = 'StageError';
}
