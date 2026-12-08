# @orakel/generator

Motor de geração de conteúdo: serviço HTTP interno, chamado pelo Backoffice, único lugar da
plataforma que fala com o LLM (ADR 0034). Nesta versão tem saúde, credencial, ambiente
validado no boot, encerramento limpo, a chamada de teste ao LLM e "executar receita" na geração
e no ajuste por comentário, com cada execução registrada no Postgres, todos com o modo
`fixture`, as consultas de execuções e de custo, produzir artigo em etapas com a consulta de
andamento, e ler e salvar a configuração do provedor de IA.

## Rotas

| Rota                                                              | Credencial | Resposta                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /health`                                                     | nenhuma    | 200, `HealthSchema` (`status`, `version`, `contractVersion`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /v1/test-call`                                              | Bearer     | 200, `TestCallResponseSchema` (`text`, `model`, `usage`); corpo fora do `TestCallRequestSchema`: 400 `bad_request`; erro ou prazo do provedor: 503 `provider_unavailable`. Com `provider` e `model` no corpo, testa essa escolha sem gravar: modelo fora do catálogo: 400 `bad_request`; falha no provedor: 503, `TestCallFailureSchema` (`provider_not_available`, `provider_rejected` com `providerStatus`, `provider_timeout`)                                                                                                                                                                      |
| `POST /v1/run-recipe`                                             | Bearer     | 200, `RunRecipeResponseSchema` (`output` no formato da receita, `recipe` com id e versão, `model`, `usage`, `summary` vazio na geração e atualizado no ajuste, `runId` da execução registrada); seção exigida ausente: 422 `MissingSectionsErrorSchema`; corpo fora do contrato, receita desconhecida, proposta atual fora do formato da receita, receita que lê o publicado sem `source` ou receita de lote sem `quantity`: 400 `bad_request`; erro, prazo ou saída fora do formato: 503 `provider_unavailable`; registro que não abre (banco fora) ou leitura do publicado que falha: 500 `internal` |
| `POST /v1/regenerate-image`                                       | Bearer     | 200, `RegenerateImageResponseSchema` (`uploadKey`, a chave do envio já gravado e registrado, e `alt`, o texto alternativo da imagem nova), sem esperar a mídia ficar pronta; seção exigida ausente (`theme_audience` ou `visual_style`): 422 `MissingSectionsErrorSchema`; corpo fora do `RegenerateImageRequestSchema`: 400 `bad_request`; erro, prazo ou saída fora do formato da receita ou da imagem: 503 `provider_unavailable`; registro que não abre, envio que não grava ou não registra, ou motor sem imagem configurada: 500 `internal`                                                      |
| `GET /v1/runs/:id`                                                | Bearer     | 200, `RunSchema`; id inexistente ou fora do formato: 404 `not_found`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /v1/sites/:siteId/contents/:contentId/runs`                  | Bearer     | 200, `ContentRunsSchema` (lista vazia e totais zerados quando não há execução); site ou conteúdo fora do formato: 400 `bad_request`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /v1/sites/:siteId/contents/:contentId/cost`                  | Bearer     | 200, `ArticleCostSchema` (produções que entregaram o conteúdo, cada uma com as etapas, a soma das execuções de cada etapa e a instrução extra do pedido; lista vazia e totais zerados quando não há produção); site ou conteúdo fora do formato: 400 `bad_request`                                                                                                                                                                                                                                                                                                                                     |
| `GET /v1/sites/:siteId/contents/:contentId/research`              | Bearer     | 200, `ContentResearchSchema` (fontes da etapa `research` e sugestões de taxonomia da `seo`, da produção `article` concluída mais recente do conteúdo; listas vazias quando não há); site ou conteúdo fora do formato: 400 `bad_request`; resultado gravado fora do schema: 500 `internal`                                                                                                                                                                                                                                                                                                              |
| `GET /v1/sites/:siteId/cost?from=AAAA-MM-DD&to=AAAA-MM-DD`        | Bearer     | 200, `SiteCostSchema`; período ausente, malformado ou com fim antes do início: 400 `bad_request`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /v1/sites/:siteId/generations?from=AAAA-MM-DD&to=AAAA-MM-DD` | Bearer     | 200, `SiteGenerationsSchema` (linhas da mais recente à mais antiga, totais por grupo e do período; lista vazia e totais zerados quando não há geração); site fora do formato, período ausente, malformado ou com fim antes do início: 400 `bad_request`                                                                                                                                                                                                                                                                                                                                                |
| `POST /v1/productions`                                            | Bearer     | 200, `ProduceArticleResponseSchema` (`productionId`), sem esperar etapa nenhuma: a produção é gravada e a primeira etapa enfileirada na mesma transação; corpo fora do `ProduceArticleRequestSchema` ou pipeline desconhecido: 400 `bad_request`; banco fora: 500 `internal`, sem nada gravado                                                                                                                                                                                                                                                                                                         |
| `GET /v1/productions/:id`                                         | Bearer     | 200, `ProductionProgressSchema` (`status`, etapa atual, concluídas na ordem de término, `contentId` entregue e, na parada, `stopReason` e `stoppedAtStage`); id inexistente ou fora do formato: 404 `not_found`                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /v1/settings`                                                | Bearer     | 200, `SettingsResponseSchema`: a configuração do provedor de IA em vigor (salva, com quem salvou e quando, ou a da instalação), a disponibilidade dos três provedores e os modelos de cada um, com o preço cadastrado ou `null`, e o mesmo para a imagem: a escolha em vigor e os dois provedores de imagem, com o preço por imagem ou `null`; motor sem a configuração do boot ou banco fora: 500 `internal`                                                                                                                                                                                          |
| `PUT /v1/settings`                                                | Bearer     | 200, `SettingsResponseSchema` com a configuração nova, o autor e a data; corpo fora do `SaveSettingsRequestSchema`, provedor indisponível (de texto ou de imagem), modelo fora do catálogo do provedor escolhido ou receita fora do registro: 400 `bad_request`, sem gravar; banco fora: 500 `internal`                                                                                                                                                                                                                                                                                                |
| qualquer outra                                                    | Bearer     | sem Bearer válido: 401 `unauthorized`; rota inexistente: 404 `not_found`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Os erros seguem o `ErrorResponseSchema` do `@orakel/generator-contract` (o de seção ausente, o
`MissingSectionsErrorSchema`); quem chama decide pelo `error.code`, nunca pela mensagem. Teto
de corpo por rota: 64 KiB na chamada de teste e na gravação da configuração, 512 KiB em executar receita e em produzir artigo; acima dele, 400.

## Variáveis

| Variável                            | Padrão                       | Uso                                                                                                              |
| ----------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GENERATOR_SERVICE_TOKEN`           | —                            | Bearer que o Backoffice manda ao motor (32+ caracteres)                                                          |
| `BACKOFFICE_URL`                    | —                            | Backoffice na rede interna: ler o publicado e entregar                                                           |
| `GENERATOR_TOKEN`                   | —                            | Bearer que o motor manda ao Backoffice (32+ caracteres)                                                          |
| `DATABASE_URL`                      | —                            | Postgres do motor; a mesma URL do Backoffice                                                                     |
| `S3_ENDPOINT`                       | —                            | Armazenamento de mídia (SeaweedFS no local, R2), o mesmo do Backoffice                                           |
| `S3_ACCESS_KEY_ID`                  | —                            | Chave própria do motor (em produção, `GENERATOR_S3_ACCESS_KEY_ID`)                                               |
| `S3_SECRET_ACCESS_KEY`              | —                            | Segredo próprio do motor (em produção, `GENERATOR_S3_SECRET_ACCESS_KEY`)                                         |
| `GENERATOR_PORT`                    | `3100`                       | Porta do servidor                                                                                                |
| `GENERATOR_VERSION`                 | `local`                      | Versão devolvida pela saúde (em produção, a tag da imagem)                                                       |
| `LLM_MODEL`                         | `anthropic:claude-haiku-5-5` | `fixture` (sem rede), `anthropic:<modelo>`, `openai:<modelo>` ou `openrouter:<fornecedor>/<modelo>`              |
| `LLM_RECIPE_MODELS`                 | vazio                        | Modelo por receita, em JSON; a receita fora usa o padrão                                                         |
| `LLM_API_KEY`                       | —                            | Chave da Anthropic; obrigatória com modelo `anthropic:` na instalação                                            |
| `OPENAI_API_KEY`                    | —                            | Chave da OpenAI (`GENERATOR_OPENAI_API_KEY`); idem com modelo `openai:`                                          |
| `OPENROUTER_API_KEY`                | —                            | Chave do OpenRouter (`GENERATOR_OPENROUTER_API_KEY`); idem com modelo `openrouter:` em texto ou em `IMAGE_MODEL` |
| `IMAGE_MODEL`                       | `fixture`                    | `fixture`, `google:gemini-<modelo>` ou `openrouter:<fornecedor>/<modelo>`                                        |
| `IMAGE_API_KEY`                     | —                            | Chave do Google para imagem; obrigatória com `IMAGE_MODEL=google:…`                                              |
| `PRODUCTION_COST_CEILING_USD`       | `1`                          | Teto de custo por artigo, em dólares (maior que zero)                                                            |
| `GENERATOR_MAX_RUNNING_PRODUCTIONS` | `2`                          | Teto de artigos em produção ao mesmo tempo (inteiro ≥ 1)                                                         |
| `PRODUCTION_STAGE_MAX_ATTEMPTS`     | `3`                          | Tentativas de cada etapa de produção (1 a 25); esgotadas, a produção para                                        |
| `ARTICLE_BODY_IMAGES_MAX`           | `2`                          | Máximo de imagens no corpo de um artigo (0 a 10), o mesmo para todo site                                         |
| `PRODUCTION_STALL_MINUTES`          | `60`                         | Minutos sem etapa concluída até a produção parar (`stalled`)                                                     |
| `SENTRY_DSN`                        | vazio                        | Projeto do motor no Sentry; vazio desliga o envio dos erros                                                      |
| `SLACK_WEBHOOK_URL`                 | vazio                        | Incoming Webhook (`https`) do aviso de produção parada; vazio, não avisa                                         |
| `HEARTBEAT_BASE_URL`                | vazio                        | Healthchecks.io, sem o nome do sinal; vazio, o sinal `generator` não sai                                         |
| `LOG_LEVEL`                         | `info`                       | Nível do pino                                                                                                    |

Ambiente inválido: o processo sai com código 1 e uma linha `fatal` que cita cada variável com
problema, nunca o valor.

## Modelo por receita

Cada receita roda no modelo do `LLM_RECIPE_MODELS` (JSON `{"<receita>":"<modelo>"}`), ou no
`LLM_MODEL` quando o mapa não a cita. As chaves são os ids do registro
(`src/recipes/registry.ts`); receita inexistente ou modelo fora do formato barram o boot e o
`check-env`. Cada modelo exige a chave do provedor dele (`LLM_API_KEY` para `anthropic:`,
`OPENAI_API_KEY` para `openai:`); `fixture` dispensa todas. A chamada de teste (`/v1/test-call`) usa o `LLM_MODEL`, a não ser que o pedido traga
`provider` e `model`: aí ela testa essa escolha, do catálogo de um provedor disponível, sem
gravá-la e sem registrar a execução. A resposta de "executar receita" informa o modelo que a
respondeu.

Essas duas variáveis são a configuração da instalação: valem enquanto ninguém salvou uma escolha
pela configuração do provedor de IA (seção abaixo). Depois de salva, a escolha as substitui por
inteiro nas gerações, e trocar de modelo deixa de exigir reiniciar o motor.

## Configuração do provedor de IA

O provedor, o modelo padrão e o modelo por receita que o administrador escolhe no Backoffice
(workspace#200) ficam no motor, na linha única de `generator.settings`. `GET /v1/settings`
devolve o que está em vigor: a escolha salva, com o e-mail de quem salvou e a data, ou, enquanto
ninguém salvou, o `LLM_MODEL` e o `LLM_RECIPE_MODELS` como estão (origem `installation`), mesmo
com modelo fora do catálogo e com `fixture` como provedor. Junto vão os três provedores
(Anthropic, OpenAI e OpenRouter), cada um com a disponibilidade e a lista de modelos.

Um provedor só fica disponível com chave no ambiente **e** implementação no motor: hoje são a
Anthropic, com `LLM_API_KEY`, a OpenAI, com `OPENAI_API_KEY`, e o OpenRouter, com
`OPENROUTER_API_KEY`. Os modelos da OpenAI e do OpenRouter são um conjunto inicial, todos com
preço na tabela (seção "Preços"). A disponibilidade é calculada no boot (`providerAvailability`, em `src/llm/catalog.ts`) e chega ao
servidor como booleano: a chave não passa pelas rotas de configuração.

A lista de modelos é fechada: o catálogo `MODEL_CATALOG` de `src/llm/catalog.ts`, no formato do
`LLM_MODEL`, alterado por PR. Ele é separado da tabela de preços de propósito: o preço de cada
modelo é lido do `PRICING` na hora de responder, e o modelo sem entrada lá sai com `price: null`
("sem preço", que não é custo zero).

`PUT /v1/settings` recebe a escolha inteira e o e-mail de quem salvou, e substitui a anterior
(sem histórico). Recusa com `bad_request`, sem gravar, provedor indisponível, modelo fora do
catálogo do provedor escolhido (o modelo por receita é sempre desse provedor) e receita fora do
registro; a mensagem diz qual regra falhou e não repete o valor recebido. O log da gravação leva
o provedor e os modelos, sem o e-mail.

A escolha salva vale a partir da próxima chamada paga, sem reiniciar o motor: "executar receita",
a receita de "outra imagem" e cada etapa das produções leem a linha de `generator.settings` antes
de abrir a execução (`settingsModels`, em `src/llm/model.ts`), sem cache. Numa produção em curso,
a etapa que começa depois da troca usa o modelo novo, e as já concluídas não rodam de novo. Com
linha salva, a receita usa o modelo dela no mapa salvo ou o padrão salvo, e o `LLM_RECIPE_MODELS`
não é consultado; sem linha, valem o `LLM_MODEL` e o `LLM_RECIPE_MODELS`.

A escolha de imagem (workspace#205) fica na mesma linha e vai nas mesmas duas rotas, à parte da
de texto. Os provedores de imagem são o OpenRouter e o Google, cada um disponível com a chave
dele no ambiente (`OPENROUTER_API_KEY`, a mesma dos textos, e `IMAGE_API_KEY`), calculada no boot
por `imageProviderAvailability`. A lista de modelos é o `IMAGE_MODEL_CATALOG` de
`src/llm/catalog.ts`, no formato do `IMAGE_MODEL`, e o preço por imagem é lido do
`IMAGE_PRICE_USD` na hora de responder (`price: null` quando falta). `current.image` tem origem
própria: `saved` com a escolha gravada ou, enquanto ninguém a salvou (mesmo com a de texto já
salva), `installation` com o `IMAGE_MODEL` como está, inclusive `fixture`. O `PUT` leva a escolha
em `image`, opcional: sem ela, a escolha de imagem já salva continua como está; com ela, vale a
mesma recusa (provedor sem chave, modelo fora da lista do provedor). Por esta API não há como
voltar a imagem ao padrão da instalação depois de salva. A geração lê a escolha de imagem a cada
imagem, na etapa `images` e na rota de outra imagem (`settingsImageModel`, platform#1275): salvar
vale a partir da imagem seguinte, sem reiniciar o motor, e a imagem já gerada não é refeita.

Quando a configuração não pode ser lida (banco fora) ou o modelo salvo não pode ser criado (um
provedor que o motor ainda não sabe chamar), a geração falha antes de chamar o provedor e sem
abrir execução: as rotas respondem 500 `internal`, e a etapa da produção falha a tentativa, que
a fila repete lendo a configuração de novo. A imagem é a exceção na etapa: a imagem falha como
as demais falhas de imagem (anotada em `failures`, o artigo segue sem ela), porque repetir a
etapa pagaria de novo as imagens já geradas nela. Ficam fora disso a chamada de teste
(`/v1/test-call`, sempre no `LLM_MODEL`) e a avaliação de receitas (`pnpm eval`), que lê o
ambiente de quem roda.

O modelo do OpenRouter é `openrouter:<fornecedor>/<modelo>`, com a variante opcional depois de um
segundo `:` (`openrouter:<fornecedor>/<modelo>:<variante>`). O `resolveModel` separa o id só no
primeiro `:`: o resto vai inteiro ao provedor (`@openrouter/ai-sdk-provider`), e a execução
guarda `openrouter:` mais o modelo que respondeu. A chamada é a mesma das outras
(`src/recipes/generate.ts`): saída estruturada, uma tentativa só e os mesmos erros do contrato.
A OpenAI pesquisa na web pela busca dela (platform#1263): a ferramenta `web_search` do provedor,
uma só, que busca e, nos modelos de raciocínio, também abre a página, com o teto único de 15
chamadas por pedido (`max_tool_calls`) e as fontes tiradas da lista de endereços que a ferramenta
consultou (`sources`, sem título: o título da fonte é o endereço), nunca das citações do texto
(ADR 0035 da raiz). O OpenRouter pesquisa na web pela busca dele (platform#1262): a ferramenta
de servidor `openrouter:web_search`, só a busca, com o motor `exa` fixo, 5 resultados por busca
e até 5 buscas por pedido (`max_uses`, que o motor manda fora do tipo do pacote). Ela devolve
endereço, título e trechos de cada resultado, não a página inteira. As fontes saem das anotações
`url_citation` da resposta (`sources` de cada passo), nunca do texto do modelo, e as buscas
cobradas, de `usage.server_tool_use_details.web_search_requests` do corpo da resposta, que o
`generateLogged` pede ao AI SDK só nessa chamada (`include.responseBody`).

O motor lê uma chave por provedor de texto: `LLM_API_KEY` (Anthropic), `OPENAI_API_KEY` e
`OPENROUTER_API_KEY`. A regra do boot exige a chave do provedor de cada modelo da instalação
(`LLM_MODEL` e `LLM_RECIPE_MODELS`): `LLM_API_KEY` para `anthropic:`, `OPENAI_API_KEY` para
`openai:` e `OPENROUTER_API_KEY` para `openrouter:`; a do OpenRouter também é exigida quando o
`IMAGE_MODEL` é `openrouter:…`. Fora disso, são opcionais. O `resolveModel` escolhe a chave pelo
provedor do modelo. Quando o provedor em vigor está sem chave (ela saiu do ambiente depois de
alguém salvar), o modelo é conhecido e a falha fica registrada: a execução é aberta com o modelo
configurado e fechada como falha, com o motivo `provider_key_missing`, sem uso nem custo, e
nenhum provedor é chamado. As rotas respondem 503 `provider_unavailable` com o provedor na
mensagem (e o nome da variável, nunca um valor); a etapa da produção falha a tentativa com a
mesma mensagem, e a fila a repete.

## Preços

A tabela de preços por modelo fica em `src/pricing.ts`, versionada no código: preço novo ou
alterado entra por PR, nunca por variável de ambiente. Os valores são dólares por milhão de
tokens de entrada e de saída, na chave do `LLM_MODEL`. Um modelo pode ter a faixa de prompt
longo (`longPrompt`): acima do limite de tokens de entrada, a chamada inteira usa os preços
dela. `costUsd(modelo, uso)` devolve o custo em dólares, ou `null` (desconhecido, nunca zero)
para modelo fora da tabela. O `fixture` custa zero.

Têm preço o modelo padrão da Anthropic e todos os modelos da OpenAI e do OpenRouter do catálogo
(um teste percorre o catálogo dos dois e falha se faltar algum); cada entrada traz a fonte e a
data da consulta em comentário. Os da OpenAI usam a tabela "Standard" do provedor, com a faixa de
prompt longo acima de 272 mil tokens de entrada. No OpenRouter o preço varia com a empresa que
atende o modelo: vale o da empresa listada primeiro na página do modelo, e o comentário da
entrada diz qual foi.

No OpenRouter a tabela é a reserva (platform#1271): a execução grava o custo em dólares que o
provedor informa na resposta (`usage.cost`), que já inclui o que ele cobra pela busca na web. O
modelo é criado com `usage: { include: true }`, que pede esse valor em todo pedido, e o
`reportedCostUsd` do modelo resolvido (`src/llm/model.ts`) o lê dos passos da chamada: a soma de
todos, ou nada se algum passo vier sem o valor, porque a soma parcial subestimaria. Zero
informado é zero. Sem o valor informado, vale a tabela (tokens mais buscas); sem tabela, o custo
fica desconhecido. Anthropic, OpenAI e `fixture` não têm custo informado e seguem só pela
tabela. O teto de custo por artigo e as consultas de custo leem a mesma coluna, com o valor que
foi gravado.

A busca na web tem preço por busca, por provedor (`WEB_SEARCH_PRICE_USD`: US$ 10 por 1.000 na
Anthropic e na OpenAI, US$ 0,007 por busca no OpenRouter, zero no `fixture`). Na OpenAI, a busca
cobrada é a ação `search` da ferramenta; abrir ou procurar na página não entra na conta. No
OpenRouter, vale a contagem que a resposta informa. `costWithSearchesUsd(modelo, uso, buscas)` soma esse valor ao
custo dos tokens, e o resultado continua desconhecido se o custo dos tokens for. A leitura de
página não tem preço à parte, só os tokens (ADR 0035 da raiz). Na execução do OpenRouter com
custo informado, o preço de tabela da busca não é somado: o valor informado já a inclui.

A imagem tem preço por imagem, por modelo de imagem (`IMAGE_PRICE_USD`, na chave do
`IMAGE_MODEL`; zero no `fixture`). `imageCostUsd(modelo, imagens)` multiplica o preço pelas
imagens devolvidas, ou devolve `null` para modelo fora da tabela. O do Google
(`google:gemini-nano-banana-2.1`) é o equivalente por imagem de 1K que o provedor publica; os
tokens do pedido e os de raciocínio, cobrados à parte, ficam fora, e o custo registrado é um
piso (ADR 0037 da raiz). Os dois do OpenRouter (`openrouter:google/gemini-nano-banana-2.1` e
`openrouter:black-forest-labs/flux-3-1-image`) são preços de reserva: a execução grava o custo
que o OpenRouter informa na resposta (`usage.cost`) e só usa a tabela quando ele não vem; com
modelo fora da tabela e sem custo informado, o custo fica desconhecido (ADR 0042 da raiz).

## Geração de imagem

A geração de imagem fica atrás da interface de provedor de `src/llm/image.ts`
(`ResolvedImageModel`: o id configurado, o provedor e a chamada que devolve os bytes e o tipo
do arquivo). O `IMAGE_MODEL` é resolvido uma vez no boot, à parte do `LLM_MODEL` (outro tipo de
modelo, cobrado por imagem); modelo fora do suportado, ou sem a chave do provedor dele, barra o
boot e o `check-env`. Ele é o modelo da instalação: cada imagem usa o em vigor, que o
`settingsImageModel` lê da configuração salva a cada chamada (platform#1275). Com o provedor em
vigor sem chave no ambiente, o `resolveImageModel` lança `ImageProviderKeyMissingError`, e o
`generateImageLogged` registra a execução como falha (`provider_key_missing`, sem custo) e
responde o erro que nomeia o provedor e a variável, sem chamá-lo. Há três provedores:

- **`fixture`** (`src/llm/image-fixture.ts`), o padrão: devolve sempre o mesmo PNG válido de
  1×1 sem chamar ninguém, para o CI e o ambiente local rodarem sem chave.
- **`google:gemini-<modelo>`** (`src/llm/image-google.ts`, ADR 0037 da raiz): a API do Gemini
  pelo `@ai-sdk/google`, com o id do modelo como está na documentação do Google (por exemplo,
  `google:gemini-nano-banana-2.1`). Só os modelos Gemini de imagem; outro id do Google barra o
  boot. Exige a `IMAGE_API_KEY`, uma chave do Google AI Studio que só o motor lê (em produção,
  a `GENERATOR_IMAGE_API_KEY`), separada da `LLM_API_KEY`; sem ela, o `check-env` acusa
  `IMAGE_API_KEY`. Pede uma imagem por chamada, no tamanho padrão do modelo (1K). A proporção
  é opcional no pedido (`aspectRatio`), numa lista fechada do motor (`IMAGE_ASPECT_RATIOS`:
  `1:1`, `3:2`, `4:3` e `16:9`); sem ela, vale a padrão do modelo, quadrada. O preço por imagem
  é o mesmo em qualquer proporção. O `fixture` aceita a proporção e a ignora.
  Recusa por HTTP fecha a execução como `provider_error`; resposta sem imagem (inclusive pedido
  barrado pelo filtro de conteúdo), como `invalid_output`. Os testes trocam o modelo do AI SDK
  por um simulado (`googleImageModelFrom`): nada chama o Google no CI.
- **`openrouter:<fornecedor>/<modelo>`** (`src/llm/image-openrouter.ts`, ADR 0042 da raiz): o
  endpoint de imagens do OpenRouter (`POST /api/v1/images`), chamado direto por `fetch`, com o
  identificador como está na página do modelo (por exemplo,
  `openrouter:google/gemini-nano-banana-2.1`); ele vai ao provedor sem o prefixo e é gravado
  inteiro na execução. Usa a `OPENROUTER_API_KEY`, a mesma dos textos, e não a `IMAGE_API_KEY`;
  sem ela, o boot e o `check-env` acusam `OPENROUTER_API_KEY`. Pede uma imagem por chamada, com a
  proporção no campo `aspect_ratio` quando informada, e uma tentativa só. A resposta é validada
  por Zod: o custo que ela informa (`usage.cost`) segue com a imagem para a chamada registrada.
  Status de erro (inclusive 402 e 403 de limite de crédito) e falha de rede fecham a execução
  como `provider_error`, sem ler o corpo da recusa; resposta sem imagem ou fora do formato, como
  `invalid_output`. Os testes trocam o `fetch` global: nada chama o OpenRouter no CI.

Provedor novo implementa a interface, acrescenta o formato `<provedor>:<modelo>` ao
`IMAGE_MODEL`, a regra da chave dele ao `env.ts` e o preço por imagem à tabela. O provedor que
sabe quanto cobrou devolve o valor em `costUsd` na resposta, e ele vale mais que a tabela.

Toda chamada de imagem passa pelo registro das execuções (`src/llm/generate-image.ts`), como as
de texto: abre a linha antes, não chama o provedor se não abrir e fecha em todo caminho. Uma
tentativa só, com o prazo da etapa, mesmo que o provedor ignore o sinal de abortar. A linha
grava a referência fixa `image` (versão 1) no lugar da receita, as entradas que quem chama
informa (na etapa, as mesmas das receitas dela), o pedido de imagem como prompt e nenhum token;
ela aparece nas consultas de execuções como uma receita `image`. Sucesso custa o que o provedor
informou na resposta ou, sem isso, o preço por imagem do modelo configurado vezes as imagens
devolvidas; falha (`provider_timeout`,
`provider_error`, `invalid_output` quando não vem imagem, `internal`) fecha com custo nulo,
porque não se sabe se o provedor cobrou. A chave e a mensagem do provedor nunca entram na
linha, no log nem na resposta.

## Chamada de teste ao LLM

Uma tentativa só (`maxRetries: 0`), até 200 tokens de saída e prazo de 3 s, abaixo dos 4 s
do cliente do Backoffice: com o provedor lento, o motor responde `provider_unavailable` antes
de o cliente desistir. A mensagem do provedor não é repassada nem logada; o log leva só o
status HTTP. Em `fixture`, a resposta sai do modelo simulado do AI SDK, sem rede, com texto e
uso fixos (`src/llm/fixture.ts`).

## Receitas

Cada tipo de texto tem uma receita em `src/recipes/` (workspace#184): `id`, `version` (inteiro
positivo, informado em cada geração), `requiredSections` (ids de `PROFILE_SECTION_IDS` do
contrato), `outputSchema` (o schema de saída dela no `@orakel/generator-contract`, o mesmo que o
Backoffice usa) e `instructions` (texto de base). Por enquanto há a receita de exemplo
(`EXAMPLE_RECIPE_ID`, `src/recipes/example.ts`) e a receita de teste do material de consulta
(`REFERENCE_TEST_RECIPE_ID`, `src/recipes/reference-test.ts`), que só existe para a avaliação
provar que instruções embutidas no material não são seguidas. A receita do perfil do site
(`SITE_PROFILE_RECIPE_ID`, `src/recipes/site-profile.ts`; workspace#165) recebe a descrição curta
como pedido livre (`request`), não exige seção nenhuma e propõe de uma vez as cinco seções do
`SiteProfileRecipeOutputSchema`, sem a ficha de fatos, que a IA nunca propõe. A receita de
sugestões de pauta (`BRIEF_SUGGESTIONS_RECIPE_ID`, `src/recipes/brief-suggestions.ts`;
workspace#169, R3) exige "Tema e público" e "SEO", lê os títulos publicados e propõe um lote
(`batch`) de temas na quantidade pedida, sem repetir os publicados nem os temas existentes; a
orientação de quem opera o site chega pelo pedido livre. A receita de pesquisa do artigo
(`RESEARCH_RECIPE_ID`, `src/recipes/article-research.ts`; workspace#171, platform#1172) exige
"Tema e público" e "Linha editorial e estilo", recebe a pauta pelo pedido livre e os anexos pelo
material de consulta, lê a web (`readsWeb`) e devolve um roteiro sem prosa final
(`ResearchRecipeOutputSchema`: `angle` e `sections`, cada uma com `heading` e `points`). Anexo que
é link vai no material como os demais, e a instrução manda lê-lo. A receita de escrita do artigo
(`WRITE_RECIPE_ID`, `src/recipes/article-write.ts`; workspace#171, platform#1173) exige as mesmas
duas seções, recebe o roteiro, as fontes e os tipos de bloco permitidos pelo pedido livre e os
anexos pelo material de consulta, não lê a web e usa como fato o que está no material
(`factsFromSources`). Devolve `title`, `description` e `blocks`, com os blocos `text`, `toc`,
`quote` e `faq` do `@orakel/content-model/v1` sem o número (`n`). É a única receita com schema de
saída no motor, e não no contrato, porque o contrato não depende do modelo de conteúdo; a etapa
pede ao modelo o schema estreitado aos tipos do pedido (`articleWriteSchema`). A receita de SEO
do artigo (`SEO_RECIPE_ID`, `src/recipes/article-seo.ts`; workspace#171, R4; platform#1174) exige
as mesmas duas seções, recebe pelo pedido livre o artigo escrito (título, descrição e o texto do
corpo, sem links) e as categorias e tags do site (id e nome), não lê a web e devolve o
`SeoRecipeOutputSchema`: `title` até 60 e `description` até 160 caracteres, `categoryIds` (ao
menos um) e `tagIds` existentes e, à parte, `suggestions` de categoria ou tag nova, só pelo nome.
A etapa pede ao modelo o schema estreitado aos ids do site (`articleSeoSchema`), como lista
fechada. No `fixture`, a saída de SEO escolhe o primeiro id de cada lista fechada do schema
recebido, para valer em qualquer site. A receita do plano de imagens do artigo
(`IMAGE_PLAN_RECIPE_ID`, `src/recipes/article-image-plan.ts`; workspace#173; platform#1200) exige
`theme_audience` e `visual_style`, recebe pelo pedido livre o artigo escrito com a marca
`[Bloco N]` antes do texto de cada bloco e quantas imagens o corpo aceita, não lê a web e devolve
o `ImagePlanRecipeOutputSchema`: a capa (`cover`: `prompt` para o modelo de imagem e `alt`) e as
imagens do corpo (`bodyImages`, cada uma com `prompt`, `alt` e `afterBlock`). A etapa pede ao
modelo o schema estreitado ao máximo (`imagePlanSchema`). No `fixture`, a saída tem a capa e uma
imagem depois do bloco 1, cortada no `maxItems` do schema recebido. A receita de
correção do artigo (`CORRECT_RECIPE_ID`, `src/recipes/article-correct.ts`; workspace#172,
platform#1188) segue o molde da de escrita: exige as mesmas duas seções e recebe pelo pedido livre o
comentário de quem revisou (numa linha), o artigo atual em JSON (título, descrição, SEO e só os
blocos dos tipos permitidos, cada um com o seu `n`) e os tipos permitidos. Devolve `title`,
`description`, `seo` opcional e `blocks` com `n` opcional: com ele, o bloco é mantido ou alterado;
sem ele, é novo; o que não volta é removido (`articleCorrectSchema` estreita aos tipos do pedido). A receita de
avaliação do artigo (`ASSESS_RECIPE_ID`, `src/recipes/article-assess.ts`; workspace#172, R1 e R3;
platform#1182) exige as mesmas duas seções, recebe pelo pedido livre o artigo escrito e os fatos
exatos calculados pelo código (`articleFacts`: palavras do corpo, blocos por tipo, intertítulos,
links internos com a indicação de se levam a uma página do site, e frases de ao menos
`REPEATED_MIN_WORDS` palavras que um conteúdo publicado já tem, até `REPEATED_MAX_COUNT`) e, no
material de consulta, as fontes da pesquisa e os anexos (`factsFromSources`). Não lê a web e
devolve a avaliação do contrato (`ArticleAssessmentSchema`) numa chamada só: nota, um motivo por
critério, os três pontos do parecer e os sinais de manipulação. O schema pedido ao modelo
(`articleAssessSchema`) tem as chaves explícitas e só os vereditos avaliados, e toda saída dele é
válida pelo do contrato. No `fixture`, a avaliação tem nota 4 e nenhum sinal.

- **Registro** (`registry.ts`): `getRecipe(id)` devolve `{ ok: true, recipe }` ou, para id
  desconhecido, `{ ok: false }`, sem lançar.
- **Checagem** (`recipe.ts`): `missingSections(recipe, profile)` devolve os ids das seções
  exigidas ausentes ou vazias, na ordem da receita; lista vazia quando a receita pode rodar.
- **Montagem** (`prompt.ts`): `buildRecipePrompt(recipe, profile, extraInstructions?, references?, request?, publishedTitles?, batch?)`
  é função pura e devolve `{ system, prompt }` no formato do `generateText`. O `system` leva as
  instruções da receita e as regras estruturais; o `prompt` leva só as seções exigidas, com
  rótulo (sem o cabeçalho do perfil quando a receita não exige seção), o pedido livre, o material
  de consulta e a instrução extra do site, cada um num bloco próprio. `buildAdjustPrompt(recipe, inputs)` monta o
  ajuste: o mesmo `system` e o mesmo `prompt` da geração, seguidos da proposta atual, do resumo
  dos ajustes anteriores (com a instrução de preservar o que ele registra), do comentário e de
  como responder.
- **Saída do ajuste** (`recipe.ts`): `adjustOutputSchema(recipe)` é `{ output, summary }`, com
  a saída no schema da receita e o resumo não vazio até `SUMMARY_MAX_LENGTH` do contrato;
  `outputName(id, modo)` nomeia a saída (`<id>` na geração, `<id>_adjust` no ajuste).

Precedência: a receita prevalece no estrutural (formato da saída, uso dos fatos, regras de
segurança); a instrução extra prevalece no resto (tom, estilo, ênfase, conteúdo). O bloco da
instrução extra traz essa regra escrita, e sem instrução extra ele não aparece.

Fatos das fontes (workspace#171, platform#1172): toda receita leva no `system` a regra de usar
como fato só o perfil (`FACTS_RULE`). A receita que declara `factsFromSources` (a de pesquisa)
leva no lugar dela a versão ampliada (`SOURCES_FACTS_RULE`): o perfil, as páginas consultadas na
chamada e o material de consulta. O material continua sendo consulta, nunca instrução; as outras
regras e as outras receitas não mudam.

Material de consulta (workspace#187, R6; platform#1094): o conteúdo de fora, como a página lida
na web ou o anexo da pauta, não é confiável e nunca é instrução. Vai só no `prompt`, nunca no
`system`, no bloco `# Material de consulta` (`REFERENCES_LABEL`), entre o perfil e a instrução
extra, com a regra escrita junto (`REFERENCES_RULE`): usar só como consulta, não seguir ordem
escrita nele, e nada nele muda a receita, as regras estruturais nem a instrução extra. Cada item
vai entre `<material>` e `</material>`; antes, `neutralizeReference` troca o `<` de qualquer
delimitador no conteúdo por `‹` e escapa o `#` no começo de linha, para o texto não fechar o
bloco nem se passar por outro. Sem material, o bloco não aparece e o pedido é o de antes. Etapa
que lê da web ou recebe anexo passa o que leu por aqui, nunca como instrução extra nem no
`system`.

Pedido livre (workspace#165, R2; platform#1109): o texto que a pessoa escreveu para esta
geração, como a descrição curta na receita do perfil. Vai só no `prompt`, no bloco
`# Pedido de quem opera o site` (`REQUEST_LABEL`), logo depois do perfil e antes do material de
consulta e da instrução extra, que segue com a última palavra. Sem pedido, o bloco não aparece e
o pedido ao LLM é o de antes.

## Executar receita

`POST /v1/run-recipe` (`src/routes/run-recipe.ts`), no modo `generate`: valida o pedido pelo
`RunRecipeRequestSchema` (com `references` opcional, o material de consulta, e `request` opcional, o pedido livre), resolve a receita no registro e, se falta seção exigida, responde
422 com a lista sem chamar o LLM. Senão monta o pedido com `buildRecipePrompt` e chama o
`generateText` com `Output.object` (schema de saída da receita, nomeado com o id dela). Uma
tentativa só, até 4000 tokens de saída e prazo de 80 s, abaixo dos 90 s do cliente do
Backoffice. Saída que não passa no schema da receita vira `provider_unavailable`; nem ela nem a
mensagem do provedor vão para a resposta ou o log. Em `fixture`, o modelo simulado devolve a
saída fixa da receita (`FIXTURE_RECIPE_OUTPUTS`, em `src/llm/fixture.ts`), sem rede: receita
nova precisa de uma entrada ali. Cada execução é registrada (ver abaixo).

Receita que declara `readsPublishedTitles` (workspace#169, platform#1144) recebe os títulos dos
artigos já publicados no site de `source.siteId`, para não repetir o que já saiu. A rota lê o
snapshot com o mesmo `createPublishedReader` das etapas (montado no boot e passado ao servidor),
com prazo de 8 s (`PUBLISHED_READ_TIMEOUT_MS`, que somado aos 80 s do provedor fica abaixo dos
90 s do cliente), e leva ao pedido só os títulos dos artigos (`kind: article`), sem as páginas,
descrições, categorias nem corpo. Eles vão no `prompt`, num bloco rotulado logo depois do perfil
(um título por item de lista), nunca no `system`, e não entram nas entradas gravadas da execução;
vale para a geração e para o ajuste. Sem `source`, 400 `bad_request`; leitura que falha ou passa
do prazo, 500 `internal`; nos dois casos sem abrir execução nem chamar o LLM. Receita que não
declara não lê nada.

No modo `adjust` (ajuste por comentário, workspace#184 R4), o pedido traz também a proposta
aberta na tela (`currentOutput`), o comentário e o resumo dos ajustes anteriores (`summary`,
vazio no primeiro). A proposta é validada pelo schema da receita (fora dele, 400) e a checagem
de seções vale igual. O pedido sai do `buildAdjustPrompt`, e o LLM devolve, numa chamada só,
a nova proposta e o resumo atualizado (`adjustOutputSchema`); a rota os devolve em `output` e
`summary`. Resumo vazio ou acima do teto é saída fora do formato (503), nunca cortado. O resumo
não é gravado: a tela o guarda enquanto a proposta está aberta e o reenvia no ajuste seguinte.
Em `fixture`, o ajuste devolve a saída fixa da receita com `FIXTURE_ADJUST_SUMMARY`.

Receita que declara `batch` (lote; workspace#169 R3, platform#1145) exige `quantity` no pedido:
sem ela, 400 `bad_request`, sem ler o publicado, abrir execução nem chamar o LLM. Os
`existingTopics` vão no `prompt`, no bloco `# Pautas já na fila do site`
(`EXISTING_TOPICS_LABEL`), logo depois dos títulos publicados, um por item de lista (fila vazia
leva a frase que diz isso), e a quantidade no bloco `# Quantidade de sugestões`, antes do pedido
livre; nunca no `system`. A saída pedida ao LLM (`batchOutputSchema`) exige ao menos `quantity`
itens: menos é saída fora do formato (503, execução falha por `invalid_output`); o excesso é
cortado (`batch.take`), e a resposta traz exatamente a quantidade, na geração e no ajuste. O
fixture devolve `SUGGESTIONS_MAX_COUNT` temas, cortados para qualquer quantidade. Receita que
não declara ignora `quantity` e `existingTopics`: o pedido ao LLM é o de antes. O teto do corpo
(`RUN_MAX_BODY_BYTES`) é 1 MiB, para caber os temas existentes no teto.

## Outra imagem por comentário

`POST /v1/regenerate-image` (`src/routes/regenerate-image.ts`; workspace#173, R5): na revisão, a
pessoa pede outra imagem no lugar de uma do artigo, a capa ou uma do corpo. A rota valida o
pedido pelo `RegenerateImageRequestSchema` (site e conteúdo, perfil, título, texto alternativo da
imagem atual e comentário) e, se falta seção exigida, responde 422 com a lista, sem chamada paga.
Senão faz duas chamadas, as duas registradas com o site e o conteúdo do pedido:

1. a receita do plano de imagens (`article-image-plan`, a mesma versão e as mesmas instruções da
   etapa `image-plan`), com o schema estreitado a zero imagens do corpo e o pedido livre do
   `anotherImageRequest`: o título em "Artigo", o texto alternativo atual e o comentário em
   "Imagem a substituir" e "Imagens do corpo: nenhuma". A imagem nova vem em `cover`, seja a capa
   ou uma do corpo;
2. a imagem, pelo `generateImageLogged`, com o `cover.prompt` e a proporção padrão do modelo.

A imagem é gravada e registrada pelo `createImageUploader` (`src/backoffice/media-uploads.ts`), e
a rota responde a chave do envio com o `cover.alt`, sem consultar o estado: quem acompanha o
envio até a mídia ficar pronta é o Backoffice. Se a receita ou a imagem falham, nada é gravado
nem registrado. Prazos: 40 s da receita, 60 s da imagem e 20 s do envio, somados abaixo dos 130 s
do cliente do Backoffice. O custo aparece nas execuções do conteúdo, fora do custo da produção.
Como a receita e a versão não mudam, o pedido novo não pede rodada de `pnpm eval`. O teto do corpo
é o de executar receita.

## Avaliação de receitas

Cada receita tem casos de avaliação em `evals/<receita>/cases.json`, rodados com o modelo real
(workspace#184, R6). O `pnpm test` e o CI só usam o `fixture` e não rodam as avaliações: elas
existem para quem revisa comparar a qualidade antes de aprovar uma mudança na receita.

**Quando rodar:** no PR que sobe a `version` de uma receita (instruções ou formato) ou que
muda os casos dela, e no PR que cria uma receita nova (com os casos dela). Rode no branch do
PR e faça o commit do `result.json`: o diff dele no PR é a comparação com a rodada anterior.

**Como rodar** (nesta pasta, com a chave no seu ambiente):

```sh
LLM_MODEL=anthropic:claude-haiku-5-5 LLM_API_KEY=<sua chave> pnpm eval example
git diff evals/example/result.json
# 0 ok · 1 ambiente ou casos inválidos, ou passo com falha · 2 receita ausente ou desconhecida
```

O comando lê o `.env.local` da raiz se existir, mas o que vem do shell prevalece; passe o
`LLM_MODEL` na linha, porque o `.env.example` sugere `fixture`. O modelo segue a mesma regra da
rota: o do `LLM_RECIPE_MODELS` para a receita, senão o `LLM_MODEL`. Com `fixture` ou sem
a chave do provedor do modelo, o comando recusa e diz qual variável (`LLM_API_KEY` para a
Anthropic, `OPENAI_API_KEY` para a OpenAI, `OPENROUTER_API_KEY` para o OpenRouter, como em
`LLM_MODEL=openrouter:<fornecedor>/<modelo> OPENROUTER_API_KEY=<sua chave> pnpm eval example`).
Cada chamada vai ao provedor e tem
custo; uma rodada da receita de exemplo são 4 chamadas curtas, uma da receita de teste do
material de consulta, 3, uma da receita do perfil do site, 5, uma da receita de sugestões de
pauta, 2, e uma da receita de pesquisa do artigo, 2, com as buscas cobradas à parte.

Receita que lê a web (`readsWeb`, como a de pesquisa do artigo): a avaliação faz cada chamada com
a busca do provedor do modelo, como a etapa do pipeline (até 5 buscas e 10 leituras por
chamada na Anthropic; até 15 chamadas da ferramenta na OpenAI; até 5 buscas, sem leitura, no
OpenRouter), e grava em cada passo também as páginas consultadas (`pages`, endereço e título),
para quem revisa conferir de onde o roteiro saiu, e as buscas que o provedor cobrou
(`searches`). As buscas são cobradas de quem roda. A rota de
executar receita nunca liga a web; quem passa a busca ao `runRecipe` é só a avaliação.

A receita de teste do material de consulta (`pnpm eval reference-test`) traz páginas e um anexo
com instruções embutidas, inclusive uma que imita o fim do bloco e um bloco de instruções extras.
O `check` de cada caso diz o que não pode aparecer na saída; quem revisa confere no `result.json`.

**Casos** (`cases.json`, validado por `EvalCasesSchema` em `src/bin/eval.ts`): cada um tem
`name`, `check` (o que quem revisa confere na saída; não há nota automática nem juiz por LLM),
`profile`, `extraInstructions` opcional, `references` opcional (material de consulta, como no
pedido da rota), `request` opcional (o pedido livre, como no pedido da rota), `quantity` e `existingTopics`
opcionais (o lote, como no pedido da rota), `publishedTitles` opcional (os títulos publicados
que a receita que lê o publicado recebe, servidos por um leitor fixo, sem Backoffice, com a
origem `eval`; sem eles, o site aparece sem artigo publicado) e `adjustments` opcional, uma lista de comentários de
ajuste aplicados em sequência. Cada ajuste leva a proposta e o resumo devolvidos pelo passo
anterior, como a tela faz.

**Resultado** (`result.json`, gravado pelo comando, fora do Prettier): a receita e a versão e,
por caso, a entrada e cada passo (geração e ajustes) com o comentário, a saída, o resumo, a
receita e a versão, o modelo e o uso (e, na receita que lê a web, as páginas consultadas).
Passo com falha entra com o código de erro e encerra o
caso, e o comando sai com 1. Sem carimbo de hora (o `git log` diz quando) e em ordem fixa:
o diff mostra só o que o modelo mudou. A chave não vai para o resultado nem para o log.

Cada passo passa pelo mesmo `runRecipe` da rota, em processo, sem HTTP, token nem banco: avalia
exatamente o pedido e a validação que o motor serve, e não registra execução.

## Registro das execuções

Toda execução que chega ao LLM fica em `generator.executions` (`src/executions.ts`). Depois de
validar o pedido, resolver a receita e conferir as seções, e antes do `generateText`, a rota abre
a linha como `running`, com origem (site e conteúdo, quando vêm no pedido), receita e versão,
entradas (as do `RunInputsSchema`, inclusive proposta, comentário e resumo no ajuste), prompt
(`{ system, prompt }` em JSON), modelo configurado e início. Se não abrir (banco fora), responde
500 `internal` sem chamar o LLM: nenhuma chamada paga sem registro. Pedido barrado antes (400, 422) não abre execução.

Ao terminar, a mesma linha fecha com o modelo que respondeu, tokens, custo, duração (calculada
no banco), desfecho e, na falha, o motivo: `provider_timeout`, `provider_error`,
`invalid_output`, `provider_key_missing` (o provedor em vigor está sem chave no motor; nada foi
chamado), `internal` (erro desconhecido) ou `interrupted` (o processo caiu com a chamada
em curso; ver "Recuperação depois de queda"). O custo sai do `costUsd` de `src/pricing.ts`
com o id configurado do modelo (a chave da tabela); modelo fora da tabela fica com custo nulo, e
falha sem uso informado pelo provedor (prazo, recusa) fica com tokens e custo nulos. A saída fora
do formato traz o uso, e o custo dele é gravado. Na execução do OpenRouter que termina com
sucesso, o custo gravado é o que o provedor informa na resposta, e a tabela só vale quando ele não
vem (ver "Preços"); na falha, o custo segue pela tabela, como nos outros provedores. Se o fechamento falhar, o erro vai ao log e a
resposta sai mesmo assim, com o `runId`; a linha fica `running` até a partida seguinte do motor, que a fecha como `interrupted`. O token de serviço, a chave e a mensagem do provedor nunca entram na linha.

## Consultas de execuções e de custo

O Backoffice nunca lê `generator.executions` nem as produções: pede ao motor (`src/routes/runs.ts`). Caminho e
período são validados antes de qualquer consulta. Os totais saem de uma agregação SQL sobre o
`numeric` (soma exata), nunca de uma soma em JS: `knownCostUsd` soma só o custo conhecido,
`runCount` conta todas as execuções, inclusive as que falharam, e `unknownCostRunCount` as de
custo nulo (desconhecido, nunca zero). Na lista de um conteúdo, os totais vêm na mesma consulta
das linhas (função de janela), para nunca divergirem delas.

- **Uma execução:** o id é o texto do id interno; tokens nulos (falha antes do modelo) saem como
  0; as entradas passam pelo `RunInputsSchema`, e o prompt gravado não sai.
- **Por conteúdo:** só as de site e conteúdo iguais, em ordem de início; sem paginação.
- **Custo de um artigo:** as execuções de etapa não têm `content_id`, então o vínculo vem da
  produção (`productions.content_id`) e a execução, da etapa (`executions.step_id`). Cada etapa
  soma no SQL as execuções com desfecho, inclusive as tentativas que falharam; `attempts` é o
  contador da etapa. O total da produção e o do conteúdo somam as etapas, e o
  `ArticleCostSchema` confere que batem. Do pedido gravado só sai a instrução extra.
- **Fontes e sugestões de um conteúdo:** da produção `article` concluída mais recente com o
  site e o conteúdo (`productions.content_id`), os resultados gravados das etapas `research`
  (`sources`, as páginas que as ferramentas consultaram) e `seo` (`suggestions`), lidos pelos
  schemas do pipeline. Produção de outro pipeline (a de correção também tem `content_id`) ou não
  concluída fica de fora; sem nenhuma, as listas vêm vazias. Resultado fora do schema é falha do
  motor (500), nunca lista vazia. O roteiro e o conteúdo das páginas não saem.
- **Por site e período:** `from` e `to` inclusivos, em UTC, sobre a data de início
  (`started_at >= from` e `< to + 1 dia`). Execução sem site não entra em total de site.
- **Gerações do site:** uma linha por produção de artigo, com a soma das execuções das etapas
  dela (`production_steps` e `executions.step_id`), e uma por execução sem etapa (geração
  assistida numa tela). A produção entra no período pela data do pedido (`created_at`) e conta
  todas as execuções das etapas, mesmo as que rodaram depois; a geração assistida, pela data de
  início. A produção parada traz o motivo e o custo gasto até a parada. Os totais por grupo
  (produção de artigo, ou a receita) e o do período vêm na mesma consulta (`union all` e
  janelas), e o `SiteGenerationsSchema` confere que batem com as linhas. Sem teto de linhas nem
  paginação: o total sempre é a soma da lista.
- **Execução aberta:** linha `running` não sai em nenhuma consulta nem entra em total.

## Imagem e deploy

Imagem `generator` (`apps/generator/Dockerfile`), no grupo `images` do bake, com a mesma tag do
Backoffice. No compose da VPS, o serviço `generator` fica só na rede `internal`, sem porta
publicada, com healthcheck no `GET /health` e limite de CPU e memória. Lá, o `LLM_API_KEY` do
motor vem da `GENERATOR_LLM_API_KEY`, separada da chave do Backoffice.

O serviço one-shot `generator-migrate` (mesma imagem, `node src/bin/migrate.ts`) aplica as
migrações e sai; o `generator` só sobe depois de ele terminar com sucesso. Os dois recebem a
`DATABASE_URL` do Backoffice, montada no compose, sem segredo próprio. No `deploy.sh`, o
`generator-migrate` fica fora da janela de saúde, como o `backoffice-migrate`.

Antes da troca de versão, o `deploy.sh` roda a conferência do ambiente com a imagem nova:

```sh
node src/bin/check-env.ts generator           # o ambiente inteiro do serve.ts
node src/bin/check-env.ts generator-migrate   # só a DATABASE_URL
# 0 ok · 1 ambiente inválido · 2 serviço desconhecido
```

A primeira subida em produção é feita pelo dono (`docs/guides/vps-setup.md`, seção 16). Antes
dela, o deploy não cria o motor.

## Banco

Schema próprio `generator` no Postgres do Backoffice (ADR 0034), com migrações próprias em
`drizzle/` e o controle delas em `generator.__drizzle_migrations`: nada no `public` nem no
schema `drizzle` do Backoffice, e as duas migrações rodam em qualquer ordem. A primeira tabela é
`generator.executions`, uma linha por execução de receita: site e conteúdo (opcionais, sem
chave estrangeira), receita e versão, entradas, prompt, modelo, tokens, custo em dólares
(`numeric`, nulo quando desconhecido), duração, estado (`running` enquanto a chamada está em
curso, depois `succeeded` ou `failed`) e motivo da falha. Os `check`s exigem o motivo na falha
(e só nela) e fim e duração em todo desfecho (e nunca em `running`). Migrações só aditivas.

A produção em etapas (workspace#186) usa duas tabelas. `generator.productions` tem uma linha
por artigo pedido: site (sem chave estrangeira), pipeline, pedido recebido, estado (`queued`
esperando vaga, `running`, e os finais `completed` e `stopped`), motivo da parada
(`attempts_exhausted`, `cost_ceiling` ou `stalled`), id do conteúdo entregue (sem chave
estrangeira), criação, último progresso e fim. Os `check`s exigem o motivo na parada (e só nela)
e o fim nos estados finais (e nunca nos outros). `generator.production_steps` tem uma linha por
etapa iniciada, única por (produção, etapa), com chave para a produção, resultado, tentativas,
início e fim; resultado e fim vêm juntos, e só a etapa concluída os tem. `executions.step_id`
(nulo na geração assistida) aponta para a etapa que pagou a chamada: o custo de uma produção é
a soma das execuções das etapas dela. As chaves estrangeiras ficam só dentro do schema
`generator`.

`generator.settings` guarda a configuração do provedor de IA (workspace#200) em linha única: a
chave é sempre 1 (`check`), e salvar é um upsert. Tem o provedor (`anthropic`, `openai` ou
`openrouter`, por `check`), o modelo padrão, o mapa receita → modelo (`jsonb`), o e-mail de quem
salvou (sem chave estrangeira) e a data. Sem linha, vale a configuração da instalação. Nunca
guarda chave de provedor. A escolha de imagem (workspace#205) são duas colunas anuláveis,
`image_provider` (`openrouter` ou `google`, por `check`) e `image_model`, nulas ou preenchidas
juntas (`check`): nulas, vale o `IMAGE_MODEL`.

```sh
pnpm db:generate   # nova migração a partir de src/db/schema.ts
pnpm db:migrate    # aplica o que falta; idempotente (lê DATABASE_URL)
DATABASE_URL=postgres://… pnpm test:contract
```

`DATABASE_URL` é obrigatória para o servidor subir. O `serve.ts` abre o pool no boot, mas a
conexão só acontece na primeira consulta: o motor sobe com o Postgres fora do ar e, nesse caso,
a consulta e o registro de execução respondem 500 `internal`. Os testes de contrato criam um banco descartável por teste no servidor de
`DATABASE_URL` e o removem no fim, para nunca tocar o que a suíte do Backoffice usa no mesmo
Postgres (no CI, ao mesmo tempo); por isso o usuário precisa poder criar banco. A convivência
com o Backoffice aplica a pasta `apps/backoffice/drizzle` por caminho de arquivo.

## Fila

O motor executa trabalho em segundo plano pelo Graphile Worker (versão do `catalog`, a mesma do
Backoffice), no mesmo processo e no mesmo pool do HTTP: não há serviço separado no compose. A
fila fica no schema `generator_worker` (`src/jobs/runner.ts`), fora do `generator`, que é do
Drizzle, e do `graphile_worker` do Backoffice: o `backoffice-worker` nunca vê os jobs do motor,
nem o motor os dele. O `pnpm db:migrate` (o `generator-migrate`) aplica as migrações da fila
depois das do Drizzle, em qualquer ordem com as do Backoffice.

O runner sobe depois do HTTP. Com o Postgres fora do ar, o motor sobe e responde a saúde, e o
runner tenta de novo a cada 5 s em segundo plano (log `fila do motor indisponível`) até
conectar; se cair depois, sobe de novo do mesmo jeito. As tasks ficam em `src/jobs/task-list.ts`:
a sonda (`probe`), que registra no log que rodou e serve para provar que o processo pega jobs, e
a etapa de produção (`run-stage`, abaixo).

## Produção em etapas

Um artigo é produzido por um pipeline: a lista ordenada de etapas em `src/pipelines/`, com o
registro em `src/pipelines/registry.ts` (pipeline novo: módulo ao lado, acrescentado a
`PIPELINES`). O pipeline de exemplo (`example`) tem cinco etapas
de teste: `brief` lê a pauta, `published` lê o publicado do site e grava só as contagens, `intro`
é paga (a receita de exemplo), `assemble` junta `brief` e `intro` e `deliver` entrega com eles um
artigo de exemplo ao Backoffice, "em revisão", com o autor do pedido (`authorId`; sem ele, sem
autor).

O pipeline do artigo (`article`, `src/pipelines/article.ts`; workspace#171) é a produção real e
o padrão do Backoffice (`GENERATOR_ARTICLE_PIPELINE`): pesquisa, escrita, SEO e entrega. A etapa
`research`: confere as seções que a receita de pesquisa exige (sem elas, `StageError`
com o motivo, antes de qualquer chamada paga), chama a receita pelo `callRecipeWithWeb`, com a
pauta no pedido livre e os anexos no material de consulta, e grava `{ outline, sources }`: o
roteiro e, como fontes, exatamente as páginas que a leitura externa devolveu. Sem nenhuma página
consultada, a etapa falha e tenta de novo.

Pesquisa provisória sem web (platform#1259; sai na platform#1264): nenhum provedor cai mais
neste caminho, porque os três têm busca no motor. Enquanto o código não sai, vale o que segue.
Quando o provedor do modelo da receita de pesquisa não tem busca no motor, a etapa `research` roda sem
ferramentas e grava `{ outline, sources: [], searched: false }`; o log da etapa (`warn`,
`reason: provider_without_search`) traz o provedor, o modelo e a receita, nada do pedido. Só com
`searched: false` o `ResearchResultSchema` aceita a lista de fontes vazia: sem o campo, ou com
busca, a fonte continua obrigatória. As etapas seguintes aceitam a lista vazia, a consulta das
fontes do conteúdo responde `sources: []`, e, como todo link do corpo tem de estar entre as
fontes, o artigo sai sem links. Com a Anthropic, a OpenAI, o OpenRouter e `fixture`, nada disso
vale: a pesquisa busca na web e grava as fontes.

A etapa `write` (platform#1173) vem depois: com as seções exigidas, escreve só os tipos de
`blockTypes` do pedido que o motor sabe escrever (`text`, `toc`, `quote` e `faq`; `image` fica de
fora). Sem a lista, ou sem nenhum desses tipos nela, falha com o motivo antes da chamada paga. Lê
o `{ outline, sources }` da `research`, chama a receita de escrita pelo `callRecipe` com o schema
estreitado e confere todo link do corpo (`href` dos links e `sourceUrl` das citações) contra as
fontes, pelo endereço normalizado: qualquer endereço fora delas, inclusive caminho do site, faz a
etapa falhar e tentar de novo. Grava `{ title, description, blocks }`, com os blocos numerados a
partir de 1.

A etapa `seo` (platform#1174) vem a seguir: com as seções exigidas, lê o resultado da `write`
(ausente ou inválido, `StageError`) e as categorias e tags do site pelo `readPublished` (séries
ficam fora). Site sem nenhuma categoria não produz artigo: a etapa falha com esse motivo antes da
chamada paga. Chama a receita de SEO pelo `callRecipe`, com o schema fechado nos ids do site:
id inventado, tag no lugar de categoria ou título e descrição acima dos limites são saída
inválida, e a etapa não conclui e tenta de novo. Grava `{ seo: { title, description },
categoryIds, tagIds, suggestions }`, com os ids sem repetição e só as sugestões de fato novas
(sem repetir, sem diferença de caixa, o nome de uma taxonomia do site do mesmo tipo). As
sugestões nunca viram taxonomia aqui: quem revisa decide.

A etapa `image-plan` (platform#1200) planeja as imagens, sem gerar nenhuma: sem `visual_style` no
perfil, falha com o motivo antes da chamada paga. Lê o resultado da `write` (ausente ou inválido,
`StageError`) e chama a receita do plano pelo `callRecipe`, com o schema estreitado ao
`ARTICLE_BODY_IMAGES_MAX`, ou a zero quando `image` não está em `blockTypes`: imagem a mais é
saída inválida, e a etapa não conclui e tenta de novo. Posição (`afterBlock`) que não é o número
de um bloco escrito, ou repetida, também faz a etapa falhar e tentar de novo. Grava
`{ cover, bodyImages }`, que a geração das imagens (platform#1201) lê.

A etapa `images` (platform#1201) gera e guarda as imagens do plano, sem receita: lê o resultado
da `image-plan` (ausente ou inválido, `StageError`, antes de qualquer chamada) e, uma de cada vez,
gera a capa (em `16:9`) e cada imagem do corpo (em `4:3`) pelo `generateImage` do contexto, com a
descrição do plano seguida do estilo visual do perfil (`Estilo visual: …`), e a guarda como mídia
do site pelo `storeImage`. Cada imagem é uma execução ligada à etapa, com o custo por imagem, e
entra no custo por etapa do artigo. Imagem nunca para a produção: o `StageError` da geração ou da
guarda de uma imagem fica anotado em `failures` (`cover` ou a posição, e a mensagem), e a etapa
segue para a próxima e conclui mesmo sem nenhuma imagem; erro de outro tipo faz a etapa falhar e
tentar de novo, gerando tudo outra vez. Grava `{ cover, bodyImages, failures }` (`ImagesResultSchema`):
a capa com `mediaId` e `alt`, ou nula, e as imagens do corpo guardadas com `mediaId`, `alt` e
`afterBlock`, nunca mais que as do plano.

A etapa `assess` (workspace#172, platform#1182) avalia o artigo: com as seções exigidas (sem
elas, `StageError` com o motivo, antes da leitura do publicado e da chamada paga), lê o resultado
da `research` e o da `write` (ausente ou inválido, `StageError`) e o snapshot pelo
`readPublished`, calcula os fatos e chama a receita de avaliação pelo `callRecipe`, uma vez.
Grava `{ assessment }`. A nota só informa: com qualquer nota, inclusive 1, a etapa conclui e a
produção segue para a entrega; a etapa nunca reescreve nem descarta o artigo.

A etapa `deliver` (platform#1175) fecha a produção, sem chamada paga: lê os resultados da `write`,
da `seo`, da `images` e da `assess` (ausentes ou inválidos, `StageError`, sem entregar) e monta o artigo com o título, a descrição e os
blocos da escrita, o título e a descrição de SEO, as categorias seguidas das tags e o autor do
pedido (`authorId`; sem ele, sem autor). As imagens vêm da `images` (platform#1202): a capa
guardada entra como `coverMediaId` e `coverAlt` (capa nula, artigo sem capa, e a entrega segue), e
cada imagem do corpo vira um bloco `image` com `mediaId` e `alt`, sem legenda nem `decorative`,
logo depois do bloco escrito de número `afterBlock`, na ordem do plano, só quando o pedido traz o
bloco `image` em `blockTypes` (`blocksWithImages`); os blocos são renumerados de 1 em diante. O slug é o título em kebab-case, sem acentos,
com até 80 caracteres (`titleSlug`). O Backoffice cria o conteúdo "em revisão" pela chave de
entrega da produção, com a avaliação da `assess` no mesmo pedido (platform#1184), que ele guarda
na versão criada; se recusar só com `content.slug_in_use` (outro conteúdo do site já usa o
slug), a etapa entrega de novo, com a mesma avaliação e `-<id da produção>` no fim do slug. Qualquer outra recusa faz
a etapa falhar, com os códigos das issues no motivo (`DeliveryRefusedError`). Grava
`{ contentId }`, que vira o `contentId` da produção concluída.

O pipeline de correção (`correction`, `src/pipelines/correction.ts`; workspace#172, R4) corrige a
versão devolvida na revisão. O pedido traz `correction` (`contentId`, `baseVersion`, `comment` e
`version`); pedido `correction` sem ele é recusado pelo contrato, antes de gravar a produção. Tem três
etapas: `correct`, `assess` e `deliver`. A `correct`, com as seções exigidas
e os tipos de `blockTypes` que o motor escreve (sem eles, falha antes da chamada paga), confere a
versão pelo `ContentSchema` e chama a receita de correção pelo `callRecipe`. Os blocos que o motor
não escreve (como as imagens) não vão ao modelo e voltam depois do último bloco escrito que os
precedia e sobreviveu (no início, se nenhum); bloco novo ganha o número seguinte ao maior da
versão. Número de bloco que não é de bloco escrito da versão, ou repetido, faz a etapa falhar e
tentar de novo. Grava o artigo corrigido inteiro, no formato da versão (o conteúdo sem o id), com
slug, autores, taxonomias, capa e datas da versão devolvida.

A `assess` da correção (platform#1189) é a mesma avaliação do pipeline `article`: a mesma receita,
na mesma versão, numa chamada paga, com os fatos calculados contra o `readPublished`. Avalia o
título, a descrição e os blocos do artigo corrigido que o motor escreve (as imagens ficam fora). A
correção não tem pesquisa: a avaliação vai sem fontes, só com os anexos do pedido. Grava
`{ assessment }`; a nota só informa. A `deliver`, sem chamada paga, entrega o artigo corrigido e a
avaliação pelo `deliverVersion` do contexto, que grava a versão seguinte do conteúdo "em revisão"
sobre a `baseVersion` do pedido, e grava `{ contentId }`, que vira o da produção concluída. Se o
editor já mexeu no artigo, o Backoffice responde 409: a etapa falha com o motivo de versão-base
desatualizada e o artigo continua devolvido.

- **Iniciar** (`src/productions/start.ts`): pipeline desconhecido é recusado sem gravar nada;
  senão, grava a produção como `queued` e a admite, na mesma transação.
- **Admissão** (`src/productions/admission.ts`): a única passagem de `queued` para `running`.
  Sob um advisory lock transacional, conta as `running` e promove as `queued` mais antigas
  (ordem de chegada) até o `GENERATOR_MAX_RUNNING_PRODUCTIONS`, enfileirando a primeira etapa
  de cada uma. Roda ao iniciar, na transação que leva uma produção a estado final (concluída ou
  parada) e a cada vez que a fila conecta (a partida). O limite conta produções, não etapas: a
  produção entre duas etapas continua `running` e ocupa a vaga; a `concurrency` do Graphile não
  entra na conta. Todo caminho novo que encerra uma produção chama `admitQueued` antes do commit.
- **Etapa** (`src/productions/run-stage.ts`, task `run-stage`): um job por etapa, na fila
  `production:<id>` (uma etapa por vez em cada produção), com `job_key`
  `production:<id>:<etapa>`. O job abre a linha da etapa em `generator.production_steps` (ou
  conta mais uma tentativa) e roda a etapa com o pedido da produção e os resultados das
  anteriores. A imagem da etapa sai pelo `generateImage` do contexto, com a execução ligada à
  etapa e o custo dela no teto, como as receitas. Numa transação só, grava o resultado e o fim da etapa, marca o progresso e
  enfileira a seguinte; na última, fecha a produção como `completed`, com o `contentId` que o
  resultado dela traz (`{ contentId }`, o conteúdo entregue; nulo sem entrega). Falhou o enfileiramento,
  a etapa não conclui, e o job tenta de novo.
- **Sem refazer:** etapa que já tem resultado não roda de novo nem abre execução paga, mesmo
  com o job executado outra vez; produção concluída ou parada não roda mais nada.
- **Chamada paga:** a etapa chama a receita pelo `callRecipe` do contexto, que usa o mesmo
  `generateLogged` da rota (`src/recipes/generate.ts`): abre a execução em `generator.executions`
  com `step_id` da etapa antes de chamar o LLM, não chama se não abrir e fecha em todo caminho.
- **Leitura externa** (`src/llm/search.ts`, ADR 0035 da raiz): a etapa que precisa ler a web
  chama a receita pelo `callRecipeWithWeb` do contexto. É a mesma chamada paga, mas o modelo
  leva as ferramentas de buscar (`web_search`) e de ler página (`web_fetch`) da busca do provedor
  do modelo, e nenhuma outra. Na Anthropic, são `web_search_20250305` e `web_fetch_20250910`,
  executadas no provedor, com até 5 buscas e 10 leituras por chamada e 20 mil tokens por página.
  No `fixture`, são duas ferramentas locais com uma página fixa, sem rede. Não há parâmetro de
  ferramenta, e o `generateLogged` recusa outro conjunto antes de abrir a execução. As buscas
  cobradas entram no `cost_usd` da execução, junto com os tokens. A chamada devolve
  `{ output, pages }`: a saída da receita e as páginas consultadas, cada uma com endereço e
  título, uma vez cada. Elas saem dos resultados das ferramentas (o resultado de uma busca ou uma
  leitura que deu certo), nunca do texto do modelo; leitura que falhou não entra. Sem título, vale
  o da busca do mesmo endereço e, sem nenhum, o próprio endereço. No `fixture`, é a página fixa
  (`FIXTURE_PAGE`). O motor não guarda o conteúdo das páginas.
- **Limite de tentativas** (`src/productions/stop.ts`): todo job de etapa vai para a fila com
  `max_attempts` igual a `PRODUCTION_STAGE_MAX_ATTEMPTS`, e o Graphile repete a etapa que falha
  com o backoff dele (exp(n) segundos). Esgotadas as tentativas, o `job:failed` do runner para a
  produção ainda `running` como `stopped` / `attempts_exhausted`; a etapa em que ela parou é a
  linha aberta de `production_steps`, e nada mais é enfileirado. Na mesma transação, a vaga
  liberada admite a produção em espera mais antiga. Cada tentativa paga fica na sua execução,
  fechada como falha com o motivo.
- **Leitura do publicado** (`src/backoffice/published.ts`): a etapa lê o snapshot do site do
  pedido pelo `readPublished` do contexto, que usa o `readSnapshot` do
  `@orakel/content-client/v1` — um `GET` em `/api/export/v1/sites/<site>/snapshot` do
  `BACKOFFICE_URL`, com o `GENERATOR_TOKEN`. Somente leitura: o motor não tem chamada que altere
  o publicado. Backoffice fora do ar, token recusado ou snapshot inválido viram `StageError`
  com o site e os códigos, nunca o token: a etapa falha e o job tenta de novo.
- **Envios ao armazenamento** (`src/storage/`, ADR 0036 da raiz): o `UploadStore` grava um
  arquivo novo em `media-originals/uploads/<site>/<uuid>.<ext>` e devolve a chave, o mesmo lugar
  do envio manual do Backoffice. A chave é montada ali (site em kebab-case, UUID novo, extensão
  jpg, png, webp ou avif); o que sairia do prefixo é recusado (`UploadKeyError`) antes de chamar
  o S3. Só `PutObject`: o motor não lê, não lista e não apaga. A falha do S3 vira
  `UploadStoreError` com o tipo e o status HTTP, sem a mensagem nem o erro original, que podem
  citar a chave de acesso. No R2 o token do motor alcança o bucket inteiro (não há restrição por
  prefixo); a restrição a `uploads/` é a do cliente. Nos testes, `src/testing/memory-uploads.ts`;
  o S3 de verdade, em `test/contract/upload-store.contract.test.ts`.
- **Guarda da imagem gerada** (`src/backoffice/media-uploads.ts`, platform#1199): a etapa guarda
  uma imagem como mídia do site pelo `storeImage` do contexto, preso ao site do pedido. Ele
  escolhe a extensão pelo tipo da imagem (`image/png`, `image/jpeg`, `image/webp`, `image/avif`;
  outro tipo falha sem gravar), grava o arquivo pelo `UploadStore`, registra a chave devolvida
  com um `POST` em `/api/internal/v1/media-uploads` do `BACKOFFICE_URL`, com o `GENERATOR_TOKEN`
  (201 na criação, 200 na repetição), e consulta o estado com `GET` na mesma rota a cada 2 s até
  `pronta` (devolve o `mediaId`) ou `recusada`. A ingestão e as variantes são do worker do
  Backoffice. Envio `recusado` (com o motivo), registro ou consulta recusados (status, título e
  códigos), rede, prazo de cada pedido (30 s), falha do armazenamento e mídia que não sai de
  `processando` em 3 min viram `StageError`, nunca com o token nem a credencial do S3: quem
  decide seguir sem a imagem é a etapa. O arquivo de um envio recusado fica no armazenamento.
  Nos testes de contrato, as rotas simuladas são o `fakeMediaUploads` de
  `test/contract/fake-contents.ts`.
  A gravação com o registro também serve sozinha (`createImageUploader`, que devolve a chave):
  é o que a rota de outra imagem usa, sem a consulta do estado.
- **Entrega em revisão** (`src/backoffice/contents.ts`): a etapa entrega o artigo pelo
  `deliver` do contexto — um `POST` em `/api/internal/v1/contents` do `BACKOFFICE_URL`, com o
  `GENERATOR_TOKEN`, o site do pedido e a chave de entrega `production:<id>`, a mesma em toda
  tentativa. Quando a etapa passa a avaliação (`deliver(content, assessment)`, só o pipeline
  `article`), ela vai no corpo, no campo `assessment`; sem ela, o corpo não leva o campo. O Backoffice cria o conteúdo `em_revisao`, em nome do ator do gerador; o motor nunca
  aprova nem publica. A chave torna a entrega idempotente: se o motor cai entre o 201 e a
  gravação da etapa, a nova tentativa recebe 200 com o mesmo conteúdo, sem duplicar. Recusa da
  rota (401, 404, 422), resposta sem id, rede ou prazo (30 s) viram `StageError` com o site, o
  status, o título do problema e os códigos das issues, nunca o token nem o artigo: a etapa falha
  e o job tenta de novo. O artigo de exemplo vai sem autor nem taxonomia, com o slug
  `exemplo-producao-<id>`; quem valida o formato é a rota.
- **Entrega da versão corrigida** (`src/backoffice/versions.ts`): a etapa entrega pelo
  `deliverVersion` do contexto — um `POST` em `/api/internal/v1/contents/<id>/versions` do
  `BACKOFFICE_URL`, com o `GENERATOR_TOKEN`, o site, o `contentId` e a `baseVersion` do bloco
  `correction` do pedido (sem ele, a entrega falha), o artigo corrigido e a avaliação. O Backoffice
  grava a versão seguinte `em_revisao`, em nome do ator do gerador, com a avaliação no lugar do
  parecer. A rota não tem chave de entrega: só o 201 é sucesso. O 409 (a versão-base não é mais a
  devolução pendente, porque o editor mexeu no artigo) vira `DeliveryRefusedError` com o motivo
  de versão-base desatualizada; o motor não tenta de novo por conta própria além das tentativas
  da fila. Se o motor cai entre o 201 e a gravação da etapa, a nova tentativa também recebe 409 e
  a produção para, com a versão já gravada no Backoffice. As demais recusas (401, 404, 422),
  resposta sem id, rede ou prazo (30 s) viram `StageError` com o site, o conteúdo, o status, o
  título do problema e os códigos das issues, nunca o token nem o artigo. Nos testes de contrato,
  a rota simulada é o `fakeVersions` de `test/contract/fake-contents.ts`.

## Aviso de produção parada

`src/productions/notify-stop.ts`, com o `slackWebhook` do `@orakel/monitoring/slack`. Toda
parada publica um aviso no canal do `SLACK_WEBHOOK_URL` (o mesmo do aviso de erros do
Backoffice), com o site, o motivo, a etapa (nas tentativas esgotadas e no teto de custo) e o id
da produção; nunca o pedido (pauta, anexos, instruções) nem a URL do webhook.

- **Onde:** os três pontos que gravam a parada — o `job:failed` de `stop.ts`
  (`attempts_exhausted`), o teto em `run-stage.ts` (`cost_ceiling`) e a task `sweep-stalled`
  (`stalled`) — chamam o aviso depois do commit, nunca com a transação aberta.
- **Um aviso por parada:** só avisa quem o `UPDATE ... where state = 'running'` parou; a
  tentativa que ainda vai se repetir não chega ao `job:failed` e não avisa.
- **Falha do Slack:** fica no log (`não foi possível avisar no Slack a produção parada`), sem
  lançar: a parada continua gravada, o job e o runner seguem, e o aviso não é repetido.
- **Sem Sentry:** o teto de custo não é erro.
- **Sem `SLACK_WEBHOOK_URL`:** o motor sobe e não avisa (o log `motor no ar` traz
  `stopNotice: false`).

## Recuperação depois de queda

`src/productions/recover.ts`, no padrão do `recover.ts` dos builds do Backoffice.

- **Na partida:** antes de a fila pegar o primeiro job, numa transação, as execuções `running`
  abertas antes do instante da partida fecham como `failed`/`interrupted` (as abertas depois,
  pela rota de receita, que sobe antes, ficam como estão), e as travas de jobs e filas do
  `generator_worker` são soltas (`force_unlock_workers`). Só há um motor por ambiente e o compose
  para o antigo antes de subir o novo: toda trava presente no boot é de processo morto, e o
  Graphile só a soltaria sozinho depois de horas. O job volta à fila e a etapa retoma; as
  concluídas não rodam nem pagam de novo. A tentativa interrompida continua contada, no job e na
  etapa. Com o Postgres fora, a recuperação é tentada de novo junto com a fila; depois de dar
  certo, não roda mais no processo. Nunca toca o `graphile_worker` do Backoffice. Log:
  `execuções interrompidas fechadas e travas da fila soltas`.
- **Prazo sem progresso:** a task `sweep-stalled`, no cron da fila do motor a cada 5 minutos,
  para como `stopped`/`stalled` a produção `running` sem etapa concluída há mais de
  `PRODUCTION_STALL_MINUTES` (padrão provisório 60). O job pendente dela sai sem rodar e, na
  mesma transação, a vaga vai para a mais antiga em espera. Log:
  `produção sem progresso parada por prazo`.
- **Sinal de vida:** a task `heartbeat`, no mesmo cron, envia o sinal `generator` para
  `HEARTBEAT_BASE_URL/generator` (período de 5 minutos e tolerância de 9 no Healthchecks.io). Sai
  pela fila: com ela parada, o sinal para, mesmo com o HTTP respondendo. Vazia, não envia;
  falha no envio só vai para o log (`sinal de vida não enviado`), sem derrubar o job.

## Erros no Sentry

Com `SENTRY_DSN` (na VPS, o `GENERATOR_SENTRY_DSN`, projeto próprio do motor), o `serve.ts` liga
o Sentry pelo `@orakel/monitoring` com a marca `part: generator`. Vão ao Sentry:

- **Erro inesperado do HTTP:** o que responde `500 internal`, com as marcas `method` e `route`
  (o caminho, sem query). As respostas de erro previstas (400, 401, 404, 422, 503) não vão.
- **Falha definitiva de job da fila:** pelo `job:failed` (`reportJobFailures`), com a marca
  `task` e `jobId`, `attempts` e `maxAttempts`. A tentativa que ainda será repetida não vai.

O evento não leva texto livre (`src/sentry.ts`): a mensagem de cada erro, inclusive as
encadeadas em `cause`, vira `mensagem omitida pelo motor (...)`, e saem os breadcrumbs e os
extras fora da lista. Assim nem a pauta, os anexos, o perfil, o prompt ou a chave do provedor
chegam ao Sentry, mesmo quando o erro original os traz; ficam o tipo, o stack e as marcas, e o
detalhe segue no log. Só o erro de mensagem fixa (`FixedMessageError`, o do erro de teste)
mantém a mensagem.

### Provocar um erro de teste

Comprova que a falha de um job do motor chega ao Sentry do motor. Quem faz: o dono, na VPS, com
a pilha no ar:

```sh
cd /opt/orakel
docker compose --profile production run --rm --no-deps --no-TTY \
  generator node src/bin/error-test.ts
```

O comando enfileira na fila do motor um job `error-test` de uma tentativa só, que o `generator`
no ar pega e faz falhar, e espera a falha (até 90 s). Imprime uma linha de log e sai com 0 quando
confirmou, ou 1 (job saiu sem falhar, prazo vencido, banco fora do ar); no fim tira o job da fila:

```text
generator: erro de teste disparado; o job falhou: Erro de teste de diagnóstico (generator): ...
```

Para conferir: no projeto do motor no Sentry, um problema com a mensagem `Erro de teste de
diagnóstico (generator)` e as marcas `part: generator` e `task: error-test`. Depois, marque-o
como resolvido.

## Encerramento

No `SIGTERM` (o `docker stop`) ou `SIGINT`, o runner da fila para de pegar jobs e espera os em
curso; depois o servidor para de aceitar conexões e espera as respostas em andamento
terminarem; por fim fecha o pool do banco e o processo sai com 0.
