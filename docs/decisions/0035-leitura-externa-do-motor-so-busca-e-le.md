# 0035 – Leitura externa do motor: só busca e lê

- Status: aceito
- Data: 2026-12-01

## Contexto

A pesquisa do artigo (workspace#171) vai ler páginas da web, e o que a web devolve pode trazer
texto escrito para manipular a IA. A operação e segurança do motor (workspace#187, R5) pede que
a etapa que lê conteúdo externo só possa buscar e ler. Cada busca também tem preço próprio, que
precisa entrar no custo da execução e no teto de custo por artigo (platform#1071). A interface
de busca do motor é a da seção 6.3 do `06-motor-de-geracao.md`, no repositório `workspace`.

Preço e limites conferidos na documentação da Anthropic em 2026-12-01
([web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool),
[web fetch](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-fetch-tool)):

- **Busca:** US$ 10 por 1.000 buscas, mais os tokens dos resultados, que contam como entrada.
  Busca que falha não é cobrada, mas conta para o `max_uses`. A resposta informa as buscas em
  `usage.server_tool_use.web_search_requests`.
- **Leitura de página:** sem cobrança à parte, só os tokens do conteúdo (página média em torno
  de 2.500 tokens; um PDF pode passar de 100 mil). `max_content_tokens` limita o conteúdo,
  aproximado e sem valer para PDF. Só lê URL que já apareceu na conversa (pedido, resultado de
  busca ou de leitura), não a que está só no `system` ou só na saída do modelo; não roda
  JavaScript.
- **Versões:** as de 2026 (`web_search_20260209`/`20260318`, `web_fetch_20260209` em diante)
  fazem filtragem dinâmica, e para isso o provedor liga sozinho a execução de código na
  chamada. As de 2025 (`web_search_20250305`, `web_fetch_20250910`) não.
- **Erros** de busca e de leitura (limite, URL recusada, conteúdo grande demais) voltam com
  HTTP 200, no resultado da ferramenta; o modelo segue com o que tem. Ferramenta desligada na
  organização pelo Console vira HTTP 400.

## Decisão

- **Interface de busca própria** (`apps/generator/src/llm/search.ts`): a busca de cada provedor
  devolve um conjunto fechado de ferramentas, `web_search` e `web_fetch`, e conta as buscas
  cobradas. A da Anthropic usa as ferramentas de provedor do `@ai-sdk/anthropic`, executadas no
  provedor; a `fixture` usa duas ferramentas locais com uma página fixa, sem rede, para o CI
  seguir sem chave. A leitura externa usa a busca do mesmo provedor do modelo da receita.
- **Só buscar e ler.** A etapa alcança a leitura externa só pelo `callRecipeWithWeb` do
  `StageContext`, que não tem parâmetro de ferramenta. O `generateLogged` recusa, antes de
  abrir a execução, qualquer conjunto que não seja exatamente o de buscar e ler. A etapa continua
  sem banco e sem Backoffice, e o `callRecipe` continua sem ferramenta nenhuma.
- **Versões de 2025** das ferramentas da Anthropic, para que a execução de código não seja
  ligada na chamada.
- **Limites por chamada:** até 5 buscas e 10 leituras (`max_uses`), com até 20 mil tokens por
  página lida. No pior caso, uma chamada custa US$ 0,05 de busca mais os tokens das páginas.
- **Custo:** o das buscas cobradas é somado ao dos tokens em `generator.executions.cost_usd`,
  pelo preço por busca em `src/pricing.ts`. Sem coluna nova. Saída fora do formato numa leitura
  externa grava custo desconhecido (`null`), porque o erro não informa as buscas feitas.
- **Registro:** a leitura externa é uma chamada de receita como as outras, pelo
  `generateLogged`. Abre e fecha a linha em `generator.executions`, ligada à etapa.

## Alternativas consideradas

- **Versões de 2026, com filtragem dinâmica:** menos tokens por página, mas o provedor executa
  código na chamada, o que passa de buscar e ler. Também não vale para ZDR.
- **Lista de ferramentas passada por quem chama, validada por uma lista de permitidas:** o
  parâmetro existiria, e um erro na lista abriria a etapa a outra ferramenta.
- **Busca separada, fora do `generateLogged`:** duplicaria o abrir e fechar da execução, e uma
  busca poderia acontecer sem a linha aberta.
- **Coluna própria para o custo da busca:** nenhuma consulta pede a separação hoje. O teto de
  custo soma `cost_usd`.

## Consequências

- O teto de custo por artigo já conta as buscas, porque elas entram no `cost_usd` da execução.
- Se o administrador desligar a busca na organização da Anthropic, a leitura externa falha como
  provedor indisponível (HTTP 400), e a etapa tenta de novo até o limite de tentativas.
- Trocar para as versões de 2026, ou acrescentar outro provedor de busca, pede nova revisão
  desta ADR. Preço novo entra por PR em `src/pricing.ts`.
- O conteúdo lido entra no pedido seguinte só como material de consulta, nunca como instrução:
  bloco rotulado próprio no `prompt`, com a regra junto e o conteúdo sem como fechar o bloco
  (platform#1094; `apps/generator/README.md`, "Receitas"). A lista de sites permitidos ou bloqueados está fora desta decisão.

## Revisão (2026-12-08): o conjunto é o do provedor

A pesquisa do artigo vai passar também pelo OpenRouter e pela OpenAI (workspace#202), e a busca
desses provedores não tem as duas ferramentas da Anthropic: a do OpenRouter só busca e devolve
trechos das páginas, e a da OpenAI é uma ferramenta só, que busca e abre a página. Exigir
"exatamente `web_search` e `web_fetch`" impediria as duas (platform#1261).

- **O conjunto é o de cada provedor, sempre dentro de buscar e ler.** A busca de um provedor
  declara `web_search`, com ou sem `web_fetch`. O `generateLogged` continua recusando, antes de
  abrir a execução, qualquer nome fora de `READ_TOOL_NAMES`, e passa a recusar também o conjunto
  sem `web_search` (vazio ou só com a leitura), no lugar de exigir as duas.
- **O que não muda:** o conjunto continua fechado em `apps/generator/src/llm/search.ts`, por
  provedor; o `callRecipeWithWeb` continua sem parâmetro de ferramenta e o `callRecipe`, sem
  ferramenta nenhuma. A Anthropic e a `fixture` continuam com as duas, nas mesmas versões e
  com os mesmos limites.
- **Alternativa descartada: qualquer subconjunto não vazio.** A leitura sozinha não é a busca
  de nenhum provedor previsto, e aceitá-la só alargaria a regra.

Cada provedor de busca novo continua pedindo revisão desta ADR, com o preço e os limites dele.

## Revisão (2026-12-08): a busca da OpenAI

A pesquisa com a OpenAI deixa de rodar sem web (platform#1263; o "sem busca" provisório da
platform#1259 seguiu só para o OpenRouter, até a revisão seguinte).

- **Ferramenta:** `web_search` do provedor (`openai.tools.webSearch` do `@ai-sdk/openai`),
  executada na OpenAI. É uma ferramenta só: busca e, **nos modelos de raciocínio**, também abre
  a página e procura nela (`open_page`, `find_in_page`). Com modelo que não é de raciocínio, a
  pesquisa fica só com o que a busca devolve. Não a `web_search_preview`, antiga.
- **Teto único de 15 chamadas da ferramenta por pedido** (`max_tool_calls`), a soma dos 5 + 10
  da Anthropic: a API da OpenAI não tem tetos separados de buscas e de leituras. O pacote só
  aceita o teto como opção de provedor da chamada, então a busca o declara em
  `WebSearch.providerOptions` e o `generateLogged` o repassa; não é parâmetro de ferramenta.
- **Fontes:** os endereços de `web_search_call.action.sources` (só os do tipo `url`), a lista
  completa do que a ferramenta consultou, e não as citações do texto (`url_citation`), que só
  trazem as mais relevantes. A lista não traz título: o título da fonte é o endereço.
- **Preço:** US$ 10 por 1.000 chamadas, mais o conteúdo da busca pelo preço de tokens do modelo,
  que já entra na conta dos tokens (https://developers.openai.com/api/docs/pricing, consultado
  em 2026-12-08).
- **Buscas cobradas:** os resultados do `web_search` cuja ação é `search`. O guia da ferramenta
  diz que a ação de busca tem custo de chamada e não fala de abrir ou procurar na página, que
  não entram na conta. Nenhuma das duas páginas diz se a chamada que falha é cobrada; ela não
  entra, porque o resultado de erro não diz qual foi a ação
  (https://developers.openai.com/api/docs/guides/tools-web-search, consultado em 2026-12-08).
- **Alternativas descartadas:** o teto por passos (`stopWhen`), que não limita as chamadas que
  o provedor faz dentro de um passo; e as fontes tiradas das citações, que misturam o citado com
  o consultado.

## Revisão (2026-12-08): a busca do OpenRouter

A pesquisa com o OpenRouter deixa de rodar sem web (platform#1262). Com isso nenhum provedor de
texto recebe mais o "sem busca" provisório da platform#1259; o código dele sai na platform#1264.

- **Ferramenta:** `openrouter:web_search`, de servidor, pelo `openrouter.tools.webSearch` do
  `@openrouter/ai-sdk-provider`. Só a busca: o pacote não tem a leitura de página
  (`openrouter:web_fetch`), e mandá-la por fora dele ficou de fora. A ferramenta está em
  **beta** no OpenRouter.
- **A busca devolve trechos, não a página.** Cada resultado traz endereço, título e trechos da
  página. O modelo escreve o roteiro com os trechos; a qualidade disso é avaliada na rodada real
  da workspace#203.
- **Motor `exa`, fixo.** Não `auto` nem `native`, que trocariam de motor e de preço conforme o
  modelo. O modo do Exa fica no padrão (`auto`); os modos `deep-lite`, `deep` e
  `deep-reasoning` custam mais e não são pedidos.
- **Limites:** 5 resultados por busca (`max_results`, de 1 a 25; 5 é o padrão do provedor,
  fixado no pedido para o custo não mudar se o padrão mudar) e 5 buscas por pedido (`max_uses`,
  o `MAX_WEB_SEARCHES` da Anthropic). Não há leitura, então não há teto de leituras.
- **O `max_uses` não está no tipo do pacote**, que só declara `maxResults`, `searchPrompt` e
  `engine`. O pacote repassa todo argumento da ferramenta em snake_case, e o motor manda
  `maxUses` com o tipo estendido em `search.ts`; testes travam o corpo do pedido
  (`max_uses: 5`). A documentação descreve o parâmetro na API Responses, e o pacote usa
  `/chat/completions`: a rodada real do `pnpm eval article-research` é a prova de que o
  provedor aceita e obedece. Subir a versão do pacote pede conferir de novo esse repasse.
- **Fontes:** as anotações `url_citation` da resposta, que o AI SDK expõe como `sources` de
  cada passo, uma vez por endereço; sem título, o título é o endereço. A busca roda no
  provedor e a chamada não traz resultado de ferramenta: as anotações são o único dado que o
  provedor devolve da busca. A documentação não diz se elas trazem tudo o que a busca achou ou
  só o que o modelo usou. Endereço que o modelo só escreve no texto não vira fonte.
- **Preço:** US$ 0,007 por busca com o Exa, com até 10 resultados inclusos e US$ 0,001 por
  resultado a mais (https://openrouter.ai/docs/guides/features/server-tools/web-search,
  consultado em 2026-12-08). Com 5 resultados por busca, o custo é sempre o da busca.
- **Buscas cobradas:** `usage.server_tool_use_details.web_search_requests` do corpo da resposta
  de cada passo; ausente conta zero. O pacote não põe a contagem no metadado do provedor, então
  a busca declara `WebSearch.readsResponseBody` e o `generateLogged` pede ao AI SDK que guarde
  o corpo da resposta (`include.responseBody`), só nessa chamada.
- **Alternativas descartadas:** entregar sem teto de buscas; chamar a API por fora do pacote
  para ter a leitura de página ou o `max_uses` tipado; contar as anotações como buscas, que
  mede resultados e não buscas.

## Revisão (2026-12-10): o modelo lista os endereços que usou

A pesquisa pelo OpenRouter falhava com "Pesquisa sem nenhuma página consultada" mesmo com a
busca feita (platform#1303). O item "Fontes" da revisão anterior dizia que não se sabia se as
anotações traziam tudo o que a busca achou; agora se sabe que não.

- **Medição.** Três chamadas reais ao `/chat/completions` em 2026-12-10, com
  `anthropic/claude-haiku-5.5`, a ferramenta `openrouter:web_search` e a instrução de não citar
  endereços: busca feita e cobrada (`web_search_requests: 1`), nenhuma anotação
  `url_citation` e nenhum outro campo do corpo com endereço. O provedor só devolve a anotação
  de uma página quando o modelo escreve o endereço dela na resposta; os resultados da busca
  não chegam a quem chama por nenhum outro caminho.
- **Decisão.** A saída da receita `article-research` ganha `urls`, os endereços das páginas
  que o modelo usou, e a instrução manda listá-los ali, só os que vieram da busca ou da
  leitura. `angle` e `sections` continuam sem endereços. A receita vai para a versão 2 e vale
  para todo provedor, sem ramo por provedor.
- **O campo não é fonte.** As páginas consultadas continuam saindo só do que o provedor
  devolve: as anotações no OpenRouter, o resultado da ferramenta na Anthropic e na OpenAI. A
  etapa `research` descarta `urls` e grava o roteiro só com `angle` e `sections`; `search.ts`
  não mudou.
- **Risco aceito.** No OpenRouter, a lista de fontes passa a depender de o modelo citar, e a
  garantia de que o endereço anotado saiu da busca é do provedor: como ele não devolve os
  resultados, o motor não tem com o que comparar. Se o provedor anotar um endereço que o
  modelo inventou, ele entra como fonte. A regra "nunca do texto do modelo" segue valendo no
  código, que só lê anotações.
- **Prova.** `pnpm eval article-research` com `LLM_MODEL=openrouter:anthropic/claude-haiku-5.5`
  e `pages` não vazio nos dois casos. Com `openrouter:openai/gpt-4.1-mini`, as anotações já
  vinham iguais aos endereços escritos na saída.
- **Alternativas descartadas:** ler os resultados no corpo bruto da resposta, que não os traz;
  a API Responses do OpenRouter, não verificada e fora do pacote em uso; buscar fora do
  modelo, com chave e custo novos, maior que o defeito.
