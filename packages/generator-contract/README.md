# @orakel/generator-contract

Contrato HTTP entre o Backoffice e o motor de geração (`apps/generator`), que conversam pela
rede interna. Só Zod: um app não importa o outro, e os dois validam pelo mesmo schema.

```ts
import { ErrorResponseSchema, TestCallResponseSchema } from '@orakel/generator-contract';

const body: unknown = await response.json();
if (!response.ok) throw new Error(ErrorResponseSchema.parse(body).error.code);
const { text, model, usage } = TestCallResponseSchema.parse(body);
```

| Schema                        | Sentido            | Conteúdo                                                                                                                            |
| ----------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `HealthSchema`                | motor → Backoffice | `status: 'ok'`, versão do motor e `contractVersion`                                                                                 |
| `TestCallRequestSchema`       | Backoffice → motor | `prompt` (1 a 4000 caracteres, sem espaços nas pontas) e, opcionais e sempre juntos, `provider` e `model`: a escolha a testar       |
| `TestCallResponseSchema`      | motor → Backoffice | `text`, `model` usado e `usage` (`inputTokens`, `outputTokens`)                                                                     |
| `TestCallFailureSchema`       | motor → Backoffice | falha do teste de uma escolha: `error.code` (um de `TEST_CALL_FAILURE_CODES`), `error.message` e, na recusa, `error.providerStatus` |
| `TestCallErrorResponseSchema` | motor → Backoffice | qualquer falha da chamada de teste: `TestCallFailureSchema` ou `ErrorResponseSchema`                                                |
| `ErrorResponseSchema`         | motor → Backoffice | `error.code` (um de `ERROR_CODES`) e `error.message`                                                                                |

O uso vem separado por tipo de token para o custo ser calculado depois.

Com `provider` e `model` no pedido, a chamada de teste usa essa escolha, sem gravá-la, e a falha
no provedor sai com código próprio: `provider_not_available` (sem chave ou sem implementação no
motor), `provider_rejected` (o provedor recusou; `providerStatus` é o status HTTP dele, ou nulo)
e `provider_timeout` (sem resposta no prazo). Modelo fora do catálogo do provedor é
`bad_request`. Sem os dois campos, a falha do provedor continua `provider_unavailable`.

## Executar receita

Uma chamada só para gerar e ajustar um texto. O Backoffice manda no pedido o perfil do site e
as instruções extras; o motor devolve a saída da receita e o resumo dos ajustes, que a tela
guarda enquanto a proposta está aberta e reenvia no ajuste seguinte (o motor não o grava).

```ts
import {
  EXAMPLE_RECIPE_ID,
  ExampleRecipeOutputSchema,
  RunRecipeErrorResponseSchema,
  RunRecipeResponseSchema,
} from '@orakel/generator-contract';

if (!response.ok) {
  const { error } = RunRecipeErrorResponseSchema.parse(body);
  if (error.code === 'missing_profile_sections') showMissing(error.missingSections);
}
const { output, recipe, summary } = RunRecipeResponseSchema.parse(body);
const { text } = ExampleRecipeOutputSchema.parse(output); // recipe.id === EXAMPLE_RECIPE_ID
```

| Schema                               | Sentido            | Conteúdo                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RunRecipeRequestSchema`             | Backoffice → motor | `mode` (`generate` ou `adjust`), `recipeId`, `profile`, `extraInstructions`, `references` (material de consulta), `request` (pedido livre), `quantity` (lote) e `existingTopics` (temas que o lote não repete) opcionais; no ajuste, também `currentOutput`, `comment` (obrigatório) e `summary`                                                                                                                                    |
| `RunRecipeResponseSchema`            | motor → Backoffice | `output`, `recipe` (`id`, `version`), `model`, `usage` e `summary` (pode vir vazio numa geração)                                                                                                                                                                                                                                                                                                                                    |
| `RunRecipeErrorResponseSchema`       | motor → Backoffice | um erro do `ErrorResponseSchema` ou o `MissingSectionsErrorSchema`                                                                                                                                                                                                                                                                                                                                                                  |
| `MissingSectionsErrorSchema`         | motor → Backoffice | `error.code: 'missing_profile_sections'`, `error.message` e `error.missingSections` (ao menos uma seção)                                                                                                                                                                                                                                                                                                                            |
| `ProfileSchema`                      | dentro do pedido   | mapa seção → texto; seção ausente ou vazia não é erro de contrato, id fora de `PROFILE_SECTION_IDS` é                                                                                                                                                                                                                                                                                                                               |
| `ExampleRecipeOutputSchema`          | saída da receita   | `text` não vazio, para a receita `EXAMPLE_RECIPE_ID`                                                                                                                                                                                                                                                                                                                                                                                |
| `ReferenceTestRecipeOutputSchema`    | saída da receita   | `text` não vazio, para a receita de teste do material de consulta `REFERENCE_TEST_RECIPE_ID`                                                                                                                                                                                                                                                                                                                                        |
| `SiteProfileRecipeOutputSchema`      | saída da receita   | um texto não vazio por seção de `PROPOSED_PROFILE_SECTION_IDS` (todas obrigatórias, nenhuma outra chave), para a receita do perfil do site `SITE_PROFILE_RECIPE_ID`                                                                                                                                                                                                                                                                 |
| `BriefSuggestionsRecipeOutputSchema` | saída da receita   | `topics`: de `SUGGESTIONS_MIN_COUNT` a `SUGGESTIONS_MAX_COUNT` temas não vazios de até `BRIEF_MAX_LENGTH`, para a receita de sugestões de pauta `BRIEF_SUGGESTIONS_RECIPE_ID`                                                                                                                                                                                                                                                       |
| `ResearchRecipeOutputSchema`         | saída da receita   | `angle` e `sections` (de 1 a `RESEARCH_SECTIONS_MAX_COUNT`, cada uma com `heading` e de 1 a `RESEARCH_POINTS_MAX_COUNT` `points`), textos não vazios de até `RESEARCH_TEXT_MAX_LENGTH`, para a receita de pesquisa do artigo `RESEARCH_RECIPE_ID`; as fontes não estão aqui, são as páginas consultadas, guardadas pelo motor                                                                                                       |
| `SeoRecipeOutputSchema`              | saída da receita   | `title` (até `SEO_TITLE_MAX_LENGTH`) e `description` (até `SEO_DESCRIPTION_MAX_LENGTH`) para buscadores, `categoryIds` (ao menos um) e `tagIds` de taxonomias existentes e, à parte, `suggestions` (até `SEO_SUGGESTIONS_MAX_COUNT` do `TaxonomySuggestionSchema`: `kind` de `SEO_TAXONOMY_KINDS` e `name`), para a receita de SEO do artigo `SEO_RECIPE_ID`; a etapa estreita os ids aos do site                                   |
| `ImagePlanRecipeOutputSchema`        | saída da receita   | `cover` (`PlannedImageSchema`: `prompt` até `IMAGE_PLAN_PROMPT_MAX_LENGTH` e `alt` até `IMAGE_PLAN_ALT_MAX_LENGTH`, não vazios) e `bodyImages` (até `IMAGE_PLAN_BODY_IMAGES_LIMIT` do `PlannedBodyImageSchema`: os mesmos campos e `afterBlock`, o número do bloco depois do qual a imagem entra), para a receita do plano de imagens do artigo `IMAGE_PLAN_RECIPE_ID`; a etapa estreita o máximo ao do motor e confere as posições |

A receita de escrita do artigo (`WRITE_RECIPE_ID`) não tem schema de saída aqui: o corpo em
blocos deriva do `@orakel/content-model/v1`, de que o contrato não depende, e o schema fica no
motor.

A receita de avaliação do artigo (`ASSESS_RECIPE_ID`, `article-assess`) devolve o
`ArticleAssessmentSchema` (seção "Avaliação do artigo", abaixo), numa chamada só.

Seções do perfil (`PROFILE_SECTION_IDS`): `theme_audience` (tema e público), `editorial_style`
(linha editorial e estilo), `seo`, `monetization`, `visual_style` e `fact_sheet` (ficha de
fatos, como texto). `output` e `currentOutput` não têm formato no envelope: cada receita
exporta o seu schema de saída aqui, e o motor e o Backoffice validam por ele. Os tetos de
tamanho são constantes: `PROFILE_SECTION_MAX_LENGTH`, `EXTRA_INSTRUCTIONS_MAX_LENGTH`,
`COMMENT_MAX_LENGTH` e `SUMMARY_MAX_LENGTH`. `references` é conteúdo não confiável (o lido da
web ou de um anexo), até `REFERENCES_MAX_COUNT` textos de até `REFERENCE_MAX_LENGTH`: o motor o
leva ao modelo como material de consulta, nunca como instrução, e a execução registrada o
guarda nas entradas (`RunInputsSchema`). `request` é o pedido livre da pessoa para esta
geração (como a descrição curta do site), até `REQUEST_MAX_LENGTH` caracteres, diferente das
instruções extras do site; a execução registrada também o guarda nas entradas. A receita do
perfil propõe de uma vez as seções de `PROPOSED_PROFILE_SECTION_IDS`, que são as de
`PROFILE_SECTION_IDS` sem `fact_sheet`: a ficha de fatos só a pessoa preenche. O erro de seção
ausente fica fora de `ERROR_CODES` para o erro comum seguir sem a lista.

Lote de sugestões (workspace#169, R3; platform#1145): `quantity` é o tamanho do lote, inteiro de
`SUGGESTIONS_MIN_COUNT` (1) a `SUGGESTIONS_MAX_COUNT` (20), e `existingTopics` são os temas que o
lote não repete (as pautas do site, mandadas pelo Backoffice), até `EXISTING_TOPICS_MAX_COUNT`
itens de até `BRIEF_MAX_LENGTH` caracteres e no máximo `EXISTING_TOPICS_MAX_TOTAL_LENGTH`
somados; acima disso, escolher o que mandar é do Backoffice. Os dois são opcionais no contrato
e a execução registrada os guarda nas entradas. A receita de sugestões de pauta
(`BRIEF_SUGGESTIONS_RECIPE_ID`) exige `quantity` e devolve exatamente essa quantidade de temas;
a orientação de quem opera o site vai em `request`, e os títulos já publicados o motor lê
sozinho (pede `source`). Outras receitas ignoram os dois campos.

## Outra imagem por comentário

`POST /v1/regenerate-image` (workspace#173, R5): na revisão, a pessoa pede outra imagem no lugar
de uma do artigo, a capa ou uma do corpo.

| Schema                          | Papel    | Campos                                                                                                                                                                                                                                                                                               |
| ------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RegenerateImageRequestSchema`  | pedido   | `source` (`siteId` e `contentId`, os dois obrigatórios), `profile` (`ProfileSchema`), `title` (até `REGENERATE_IMAGE_TITLE_MAX_LENGTH`), `currentAlt` (o texto alternativo da imagem atual, até `REGENERATE_IMAGE_ALT_MAX_LENGTH`; pode ser vazio) e `comment` (não vazio, até `COMMENT_MAX_LENGTH`) |
| `RegenerateImageResponseSchema` | resposta | `uploadKey` (a chave do envio gravado e registrado, até `UPLOAD_KEY_MAX_LENGTH`) e `alt` (o texto alternativo da imagem nova, até `IMAGE_PLAN_ALT_MAX_LENGTH`)                                                                                                                                       |

O motor planeja a imagem com a receita do plano de imagens (`IMAGE_PLAN_RECIPE_ID`), só com a
capa, e por isso o perfil precisa das seções `theme_audience` e `visual_style`: sem uma delas, a
resposta é o `MissingSectionsErrorSchema` (422), como em executar receita, sem chamada paga. A
resposta sai logo depois do registro do envio: a mídia ainda pode estar em processamento, e quem
acompanha o envio pela chave é o Backoffice. As duas execuções do pedido (a da receita e a da
imagem) ficam ligadas ao `source`. Os erros seguem o `RunRecipeErrorResponseSchema`.

## Execuções e custo

O motor registra cada execução de receita e serve as consultas; o Backoffice nunca lê as
tabelas do motor. No pedido de "executar receita", `source` diz de qual site e conteúdo é a
geração (os dois opcionais; conteúdo só dentro do site); a resposta traz `runId` quando a
execução foi registrada. O custo é em dólares e é `null` quando desconhecido (modelo sem preço
no motor), nunca 0: o total soma só o custo conhecido e conta à parte as execuções sem ele.
Execução sem `source` (a tela de exemplo) não entra no total de nenhum site.

```ts
import { SiteCostSchema } from '@orakel/generator-contract';

const { knownCostUsd, runCount, unknownCostRunCount } = SiteCostSchema.parse(body);
```

| Schema              | Sentido            | Conteúdo                                                                                                                                               |
| ------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RunSourceSchema`   | dentro do pedido   | `siteId` e `contentId` opcional (inteiro positivo, por site)                                                                                           |
| `RunSchema`         | motor → Backoffice | `id`, `source` (ou `null`), `recipe`, `inputs` (as entradas do pedido, por `mode`), `model`, `usage`, `costUsd`, `durationMs`, `startedAt` e `outcome` |
| `RunOutcomeSchema`  | dentro da execução | `status: 'succeeded'`, ou `status: 'failed'` com `reason` (obrigatório)                                                                                |
| `ContentRunsSchema` | motor → Backoffice | `siteId`, `contentId`, `runs` (da mais antiga à mais recente) e os totais                                                                              |
| `SiteCostSchema`    | motor → Backoffice | `siteId`, `from` e `to` (datas ISO, inclusivas, em UTC) e os totais                                                                                    |

Totais: `knownCostUsd` (soma do custo conhecido), `runCount` (execuções) e
`unknownCostRunCount` (execuções com custo desconhecido, nunca acima de `runCount`). Numa
execução com falha, tokens e custo são os gastos até ela.

## Produzir artigo

O Backoffice pede a produção de um artigo e o motor responde na hora com o id, sem esperar as
etapas; o andamento é consultado depois pelo id. O pipeline é a lista ordenada de etapas
registrada no motor (pipeline desconhecido é `bad_request`). A pauta e os anexos trafegam como
texto, no formato mínimo do pipeline de exemplo; estruturá-los depois é mudança aditiva.

```ts
import { ProductionProgressSchema } from '@orakel/generator-contract';

const progress = ProductionProgressSchema.parse(body);
if (progress.status === 'stopped') showStop(progress.stopReason, progress.stoppedAtStage);
```

| Schema                         | Sentido            | Conteúdo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProduceArticleRequestSchema`  | Backoffice → motor | `siteId`, `pipelineId`, `brief` (pauta), `attachments` opcional (textos), `authorId` opcional (id do autor no site; sem ele, artigo sem autor), `blockTypes` opcional (tipos de bloco que o site exibe, da release registrada no Backoffice; lista não vazia; sem ela, ou sem nenhum tipo que o motor escreve, a etapa de escrita do pipeline `article` falha), `correction` (exigido no pipeline `correction`, ignorado nos demais: `contentId`, `baseVersion`, `comment` e `version`, os dados da versão devolvida com ao menos um bloco de `n` e `type`), `profile` e `extraInstructions` opcional, como em "executar receita" |
| `ProduceArticleResponseSchema` | motor → Backoffice | `productionId` (id opaco)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ProductionProgressSchema`     | motor → Backoffice | `status`, `productionId`, `siteId`, `pipelineId`, `stages` (as etapas do pipeline, na ordem dele), `completedStages`, `currentStage` (só em `running`), `contentId` (ou `null`); em `stopped`, `stopReason` e `stoppedAtStage`                                                                                                                                                                                                                                                                                                                                                                                                    |

Estados (`PRODUCTION_STATUSES`): `queued` (em espera por vaga), `running` (em produção),
`completed` (concluída) e `stopped` (parada). Motivos de parada (`PRODUCTION_STOP_REASONS`):
`attempts_exhausted` (tentativas da etapa esgotadas), `cost_ceiling` (teto de custo) e
`stalled` (prazo sem progresso). Etapas são identificadas pelo id dentro do pipeline, nunca
pela posição; uma etapa não se repete entre as concluídas nem aparece lá enquanto está em curso
ou é a da parada. Tetos: `BRIEF_MAX_LENGTH`, `ATTACHMENT_MAX_LENGTH` e `ATTACHMENTS_MAX_COUNT`.

Correção (`CORRECTION_PIPELINE_ID`, receita `CORRECT_RECIPE_ID`): o pedido leva a versão
devolvida do artigo como veio do Backoffice, opaca para o contrato, que não depende do modelo de
conteúdo; o motor a confere inteira. Pedido `correction` sem `correction` é `bad_request`, antes
de virar produção. O comentário tem o teto `COMMENT_MAX_LENGTH`.

## Avaliação do artigo

O motor avalia o artigo antes de entregá-lo, e o Backoffice guarda a avaliação por versão e a
mostra na revisão. A avaliação só informa: nunca aprova nem impede a aprovação. Os pontos e os
vereditos do parecer são os do parecer automático do Backoffice.

```ts
import { ArticleAssessmentSchema } from '@orakel/generator-contract';

const assessment = ArticleAssessmentSchema.parse(body);
if (assessment.score < 4 || assessment.manipulationSignals.length > 0) markForReview(assessment);
```

| Schema                    | Sentido            | Conteúdo                                                                                                                                                                                     |
| ------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ArticleAssessmentSchema` | motor → Backoffice | `score` (inteiro de 1 a 5), `criteria` (um motivo por critério de `ASSESSMENT_CRITERIA`), `opinion` (os três pontos de `OPINION_POINT_KEYS`) e `manipulationSignals` (lista, pode ser vazia) |

Critérios (`ASSESSMENT_CRITERIA`): `estrutura_blocos`, `tamanho`, `valor_original`,
`trechos_repetidos` e `links_internos`; todos são obrigatórios. Pontos do parecer
(`OPINION_POINT_KEYS`): `valor_original`, `politicas_anuncios_afiliados` e `linha_editorial`,
todos obrigatórios. Vereditos (`OPINION_VERDICTS`): `atende`, `nao_atende` e `inconclusivo`
exigem `justification` e ao menos um trecho em `excerpts`; `nao_avaliado` (o ponto que não foi
avaliado, como a linha editorial de um site sem contexto editorial) não traz nenhum dos dois.
Cada sinal de manipulação (`ManipulationSignalSchema`) traz `description` e ao menos um trecho
do artigo. Os trechos são copiados literalmente do artigo e não são aparados. Tetos:
`CRITERION_REASON_MAX_LENGTH`, `JUSTIFICATION_MAX_LENGTH`, `SIGNAL_DESCRIPTION_MAX_LENGTH`,
`EXCERPT_MAX_LENGTH`, `EXCERPTS_MAX_COUNT` e `MANIPULATION_SIGNALS_MAX_COUNT`.

## Custo do artigo e gerações do site

As duas respostas das telas de custo (workspace#167). Cada total vem com a lista que ele soma, e
o schema recusa total que não bate: o custo conhecido com tolerância de ponto flutuante
(`1e-9`), as contagens exatas. Custo desconhecido segue contado à parte, nunca como zero.

```ts
import { SiteGenerationsSchema } from '@orakel/generator-contract';

const { generations, groups, knownCostUsd } = SiteGenerationsSchema.parse(body);
```

| Schema                        | Sentido            | Conteúdo                                                                                                                                          |
| ----------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ArticleCostSchema`           | motor → Backoffice | `siteId`, `contentId`, `productions` (as que entregaram o conteúdo; vazia sem produção) e os totais                                               |
| `ArticleProductionCostSchema` | dentro do artigo   | `productionId`, `status`, `requestedAt`, `extraInstructions` (ausente quando não havia), `stages` e os totais, que somam as etapas                |
| `StageCostSchema`             | dentro da produção | `stageId`, `attempts` e os totais das execuções da etapa                                                                                          |
| `SiteGenerationsSchema`       | motor → Backoffice | `siteId`, `from` e `to` (inclusivos, em UTC; a produção entra no dia em que foi pedida), `generations`, `groups` e os totais, que somam as linhas |
| `SiteGenerationSchema`        | dentro da lista    | `kind: 'article_production'` ou `kind: 'recipe_run'` (abaixo)                                                                                     |
| `GenerationGroupTotalSchema`  | dentro da lista    | `group` (`{ kind: 'article_production' }` ou `{ kind: 'recipe', recipeId }`) e os totais das linhas do grupo, um por grupo                        |

Linha de produção de artigo: uma por produção, com `productionId`, `pipelineId`, `status`,
`contentId` (nulo sem entrega), `startedAt` e os totais, que somam as etapas; com
`status: 'stopped'`, `stopReason` é obrigatório. Linha de geração assistida: uma por execução,
com `runId`, `recipe` (id e versão), `outcome`, `costUsd` e `startedAt`; conta como uma
execução, de custo desconhecido quando `costUsd` é `null`. Traduzir o grupo para o tipo de
conteúdo é do Backoffice.

## Fontes e sugestões do conteúdo

A resposta da consulta das fontes de um conteúdo (workspace#171), servida pelo motor a partir dos
resultados gravados das etapas `research` e `seo` da produção `article` concluída mais recente
que entregou o conteúdo. Sem essa produção, as duas listas vêm vazias. O Backoffice não guarda
nenhuma das duas.

| Schema                  | Sentido            | Conteúdo                                                                                                       |
| ----------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `ContentResearchSchema` | motor → Backoffice | `siteId`, `contentId`, `sources` e `suggestions` (`TaxonomySuggestionSchema`: `kind` e `name`; pode ser vazia) |
| `ResearchSourceSchema`  | dentro da resposta | `title` e `url` de uma página que as ferramentas de fato consultaram                                           |

## Configuração do provedor de IA

A resposta de `GET` e de `PUT /v1/settings` e o pedido de gravação (workspace#200). A
configuração fica no motor; o Backoffice só a lê e a salva, mandando o e-mail de quem salvou.
Nenhum dos schemas leva chave de provedor.

| Schema                       | Sentido             | Conteúdo                                                                                                                                                                                           |
| ---------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SettingsResponseSchema`     | motor → Backoffice  | `current` (a configuração em vigor), `providers` (os de texto, um de cada, na ordem de `SETTINGS_PROVIDERS`) e `imageProviders` (os de imagem, um de cada, na ordem de `IMAGE_SETTINGS_PROVIDERS`) |
| `CurrentSettingsSchema`      | dentro da resposta  | `origin: 'installation'` ou `'saved'`, `provider`, `defaultModel`, `recipeModels` (receita → modelo) e `image` (a escolha de imagem em vigor); na salva, também `savedBy` (e-mail) e `savedAt`     |
| `CurrentImageSettingsSchema` | dentro de `current` | `origin: 'installation'` ou `'saved'`, `provider` e `model` (`<provedor>:<modelo>`, como no `IMAGE_MODEL`)                                                                                         |
| `ProviderStatusSchema`       | dentro da resposta  | `id`, `available` (chave no ambiente e implementação no motor) e `models`, a lista fechada do provedor                                                                                             |
| `CatalogModelSchema`         | dentro do provedor  | `id` (`<provedor>:<modelo>`) e `price` (`inputUsdPerMillion` e `outputUsdPerMillion`), ou `price: null` quando o modelo não tem preço cadastrado                                                   |
| `ImageProviderStatusSchema`  | dentro da resposta  | `id` (um de `IMAGE_SETTINGS_PROVIDERS`), `available` (a chave do provedor no ambiente) e `models`, a lista fechada do provedor                                                                     |
| `ImageCatalogModelSchema`    | dentro do provedor  | `id` (`<provedor>:<modelo>`) e `price` (`usdPerImage`), ou `price: null` quando o modelo não tem preço cadastrado                                                                                  |
| `SaveSettingsRequestSchema`  | Backoffice → motor  | `provider` (um de `SETTINGS_PROVIDERS`), `defaultModel`, `recipeModels`, `savedBy` e, opcional, `image` (`ImageChoiceSchema`: `provider` e `model`); substitui a escolha de texto inteira          |

Na origem `installation` ninguém salvou: valem o `LLM_MODEL` e o `LLM_RECIPE_MODELS` do motor
como estão, mesmo com modelo fora do catálogo, e o provedor pode ser `fixture`. Na gravação, o
motor responde `bad_request` (`ErrorResponseSchema`) a provedor indisponível, a modelo fora do
catálogo do provedor escolhido e a receita fora do registro.

A escolha de imagem (workspace#205) tem origem própria, porque a configuração pode ter sido salva
sem ela: em `installation` vale o `IMAGE_MODEL` do motor como está, e o provedor pode ser
`fixture`; em `saved`, quem salvou e quando são os da configuração. Sem configuração salva, a
imagem só pode ser a da instalação. O pedido de gravação sem `image` mantém a escolha de imagem
já salva; com ela, o motor responde `bad_request` a provedor de imagem sem chave e a modelo fora
da lista do provedor.

Comandos (nesta pasta): `pnpm test` · `pnpm lint` · `pnpm typecheck`.
