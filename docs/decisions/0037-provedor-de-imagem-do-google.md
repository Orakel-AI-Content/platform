# 0037 – Provedor de imagem do Google: API do Gemini, preço por imagem

- Status: aceito
- Data: 2026-12-05

## Contexto

A capa e as imagens do artigo (workspace#173) saem do motor por uma interface de provedor
(`apps/generator/src/llm/image.ts`, platform#1195), com o modelo escolhido por configuração e o
custo registrado por imagem. O primeiro provedor é o Google (`06-motor-de-geracao.md`, seção 6.4,
no repositório `workspace`), com o preço e os limites a confirmar antes de implementar.

Preço e limites conferidos na documentação da API do Gemini em 2026-12-05
([preços](https://aistudio.google.com/docs/pricing),
[geração de imagem](https://aistudio.google.com/docs/image-generation),
[modelos descontinuados](https://aistudio.google.com/docs/deprecations),
[limites de uso](https://aistudio.google.com/docs/rate-limits); os endereços
`ai.google.dev/gemini-api/docs/*` redirecionam para esses):

- **A família Imagen foi desligada.** Os `imagen-4.0-*` saíram do ar em 2026-08-17, com o
  `gemini-nano-banana-2.1` como substituto. Só restam os modelos Gemini de imagem, e o
  `@ai-sdk/google` recusa id que não comece por `gemini-`.
- **Cobrança por token, com equivalente por imagem publicado.** No `gemini-nano-banana-2.1`
  (lançado em 2026-10-06, sem data de desligamento anunciada): saída de imagem a US$ 30 por
  milhão de tokens, o que a tabela dá como US$ 0,0336 por imagem de 1K (1024×1024, 1.120 tokens),
  US$ 0,0504 na de 2K e US$ 0,113 na de 4K. Cobrados à parte: entrada a US$ 1,50 por milhão de
  tokens e saída de "texto e raciocínio" a US$ 7,50 por milhão. A documentação não diz quantos
  tokens de raciocínio uma imagem consome.
- **Só no nível pago.** Nenhum modelo de imagem está na franquia gratuita: o projeto precisa de
  conta de faturamento.
- **Limites de uso por projeto, não publicados por modelo.** A página não traz requisições nem
  imagens por minuto ou por dia dos modelos de imagem: os limites dependem do nível de uso (o
  nível 1 é o da conta de faturamento recém-vinculada) e aparecem no Google AI Studio, em
  `aistudio.google.com/rate-limit`. Valem para o projeto inteiro, não por chave.
- **Imagem:** uma por chamada pelo AI SDK. O tamanho sai em 1K, 2K ou 4K, e a proporção numa
  lista fechada (1:1, 3:2, 4:3, 16:9 e outras), escolhida por parâmetro; o parâmetro de tamanho
  em pixels não é aceito. Toda imagem leva a marca d'água SynthID.
- **Sem imagem na resposta:** pelo código do `@ai-sdk/google`, quando o filtro de conteúdo
  barra o pedido a chamada responde sem imagem, e o AI SDK não tenta de novo. A documentação do
  Google não descreve esse caso.
- **Não confirmado na documentação:** o limite de tokens do pedido, o formato do arquivo
  devolvido (os exemplos usam PNG e JPEG) e as regras para gerar pessoas.

## Decisão

- **API do Gemini com chave do Google AI Studio**, pelo `@ai-sdk/google` (versão no `catalog`,
  na mesma linha de dependências do `ai` e do `@ai-sdk/anthropic`), em
  `apps/generator/src/llm/image-google.ts`, atrás da interface de `image.ts`.
- **`IMAGE_MODEL=google:gemini-<modelo>`**, com o id do modelo como está na documentação. Id do
  Google que não seja Gemini é recusado no boot e no `check-env`, não na primeira chamada. O
  padrão continua `fixture`.
- **Chave própria, `IMAGE_API_KEY`**, que só o motor lê; no `production.env` ela é a
  `GENERATOR_IMAGE_API_KEY`. Fora de `fixture`, sem ela o `check-env` barra a versão. A chave vai
  ao provedor só no cabeçalho da chamada e nunca para log, erro, resposta nem banco.
- **Modelo inicial na tabela de preços: `gemini-nano-banana-2.1`, a US$ 0,0336 por imagem.** É o
  substituto que o Google indica para o Imagen e não tem data de desligamento. O motor pede uma
  imagem por chamada, no tamanho padrão (1K), e é esse o preço em `IMAGE_PRICE_USD`
  (`src/pricing.ts`).
- **O custo registrado é o da imagem, não o da chamada inteira.** Os tokens do pedido e os de
  raciocínio ficam fora: a interface da platform#1195 cobra por imagem e não leva o uso de
  tokens. O valor gravado em `generator.executions.cost_usd` é, portanto, um piso.
- **Uma tentativa por chamada** (`maxRetries: 0`), com o prazo da chamada registrada. Recusa por
  HTTP fecha a execução como `provider_error`, só com o status; resposta sem imagem, como
  `invalid_output`. Nos dois casos o custo fica desconhecido (`null`).

## Alternativas consideradas

- **Vertex AI:** pede conta de serviço em vez de chave, outro pacote e outra forma de guardar a
  credencial. Nada do que a Story precisa depende dele.
- **Imagen**, como previsto no planejamento: não existe mais na API.
- **Reusar a `LLM_API_KEY`:** é de outro provedor e tem rotação própria.
- **Cobrar pelos tokens da resposta**, em vez do preço por imagem: daria o custo exato, mas muda
  a interface de imagem e a chamada registrada, que acabaram de entrar. Fica para depois da
  rodada real, se a diferença pesar.
- **`gemini-3.1-flash-lite-image`** (mesmo preço por imagem de 1K, entrada mais barata) e
  **`gemini-2.5-flash-image`** (US$ 0,039, desligamento em 2027-03-15): o primeiro pode entrar
  na tabela por PR depois da rodada real; o segundo já tem data para sair.

## Consequências

- O teto de custo por artigo (platform#1071) conta as imagens pelo preço da tabela, um pouco
  abaixo do que o Google cobra. A rodada real compara o custo registrado com a fatura do
  projeto; se a diferença pesar, o preço da tabela sobe ou o custo passa a sair dos tokens, com
  nova revisão desta ADR.
- Modelo do Google fora da tabela gera a imagem com custo desconhecido (`null`), que não entra
  no teto. Modelo novo entra por PR em `src/pricing.ts`, com a fonte e a data.
- Pedir outro tamanho (2K, 4K) muda o preço por imagem: quem acrescentar o tamanho ao pedido
  acrescenta o preço dele.
- O limite de gasto no provedor é o orçamento com alerta do projeto no Google Cloud, que só
  avisa. Quem corta é o teto de custo por artigo do motor.
- O `gemini-nano-banana-2.1` não tem data de desligamento, mas os modelos de imagem do Google
  têm saído de linha em cerca de um ano: a troca é o valor do `IMAGE_MODEL` mais a linha da
  tabela de preços.
- A chave é criada pelo dono no Google AI Studio (workspace#191), restrita à Generative Language
  API, e entra no calendário de rotação (`docs/guides/rotation.md`).
