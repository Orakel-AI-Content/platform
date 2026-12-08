# 0042 – Provedor de imagem do OpenRouter: endpoint de imagens, chave dos textos, custo informado

- Status: aceito
- Data: 2026-12-08

## Contexto

A capa e as imagens do corpo do artigo saem do motor por uma interface de provedor
(`apps/generator/src/llm/image.ts`), e o único provedor real era o Google
([ADR 0037](0037-provedor-de-imagem-do-google.md)), com chave própria. A workspace#205 pede as
imagens pelo OpenRouter, com a mesma chave dos textos (platform#1256), para o dono manter uma
conta e uma chave só. O refinamento escolheu dois modelos: `google/gemini-nano-banana-2.1`, o
mesmo da ADR 0037, e `black-forest-labs/flux-3-1-image`, uma alternativa barata.

Conferido na documentação do OpenRouter em 2026-12-08
([geração de imagem](https://openrouter.ai/docs/guides/overview/multimodal/image-generation),
[limites](https://openrouter.ai/docs/api-reference/limits),
[`google/gemini-nano-banana-2.1`](https://openrouter.ai/google/gemini-nano-banana-2.1),
[`black-forest-labs/flux-3-1-image`](https://openrouter.ai/black-forest-labs/flux-3-1-image)):

- **Endpoint próprio:** `POST https://openrouter.ai/api/v1/images`, com `model` e `prompt`
  obrigatórios. A imagem volta em `data[].b64_json` (o padrão, ou com `response_format:
"b64_json"`) com o tipo em `data[].media_type`; com `response_format: "url"`, volta um endereço
  assinado que expira em 24 horas.
- **Custo na resposta:** `usage.cost`, em dólares, "quando disponível". Geração que falha não é
  cobrada.
- **Proporção:** campo `aspect_ratio`; cada modelo aceita uma lista, e o provedor ajusta para a
  mais próxima da lista dele. O tamanho vai em `resolution` (faixas como `1K`, `2K`, `4K`), não
  em pixels.
- **Limites:** a documentação não publica limite numérico de requisições para modelo pago ("temos
  limites diferentes para modelos diferentes"). Os limites são três, cada um com o status dele:
  crédito, 402 (saldo esgotado ou negativo, ou o orçamento das chamadas em andamento, que é
  passageiro e vem com `Retry-After`); orçamento, 403 (teto de gasto da chave, do workspace ou de
  uma regra); e taxa, 429, que também pode vir do provedor de origem. Geração que não termina
  volta 502, sem resultado parcial.

| Modelo                             | Preço                                                                          | Proporções aceitas                                                                    | Tamanho                      | Imagens por chamada |
| ---------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------- | ------------------- |
| `google/gemini-nano-banana-2.1`    | US$ 1,50 por milhão de tokens de entrada, US$ 30 por milhão de saída de imagem | 1:1, 1:4, 1:8, 2:3, 3:2, 3:4, 4:1, 4:3, 4:5, 5:4, 8:1, 9:16, 16:9, 21:9               | 1K, 2K, 4K                   | 1                   |
| `black-forest-labs/flux-3-1-image` | a partir de US$ 0,0075 por imagem, conforme a qualidade e o tamanho            | 21:9, 2:1, 16:9, 3:2, 7:5, 4:3, 5:4, 1:1, 4:5, 3:4, 5:7, 2:3, 9:16, 1:2, 9:21, `auto` | 1K, 1.5K, 2K, 2.5K, 3.5K, 4K | 1                   |

As quatro proporções que o motor pede (`1:1`, `3:2`, `4:3`, `16:9`) são aceitas pelos dois
modelos. Não confirmado na documentação: o limite de requisições por minuto de cada modelo, o
tamanho em pixels de cada faixa, o preço por imagem do Gemini (a página só dá o preço por token)
e o preço de cada combinação de qualidade e tamanho do Flux. Nenhum dos dois modelos está no
roteamento restrito à União Europeia.

## Decisão

- **OpenRouter como provedor de imagem**, em `apps/generator/src/llm/image-openrouter.ts`, atrás
  da interface de `image.ts`, chamando o endpoint de imagens direto por `fetch`, com a resposta
  validada por Zod.
- **`IMAGE_MODEL=openrouter:<fornecedor>/<modelo>`**, com o identificador como está na página do
  modelo; ele vai ao provedor sem o prefixo e é gravado inteiro na execução. O padrão continua
  `fixture`, e o Google continua como está.
- **A chave é a `OPENROUTER_API_KEY` dos textos**, não a `IMAGE_API_KEY`, que segue só do Google.
  Nenhuma chave nem variável nova. A exigência passa a ser por provedor: com `openrouter:` e sem a
  `OPENROUTER_API_KEY`, o boot e o `check-env` barram citando a variável; a `IMAGE_API_KEY` só é
  exigida com `google:`. A chave vai só no cabeçalho da chamada e nunca para log, erro, resposta
  nem banco.
- **O custo gravado é o que o OpenRouter informa** (`usage.cost`), pela decisão da workspace#203.
  Sem ele, vale o preço por imagem de `IMAGE_PRICE_USD` (`src/pricing.ts`); com modelo fora da
  tabela e sem custo informado, o custo fica desconhecido (`null`). O valor informado viaja na
  resposta do provedor, e quem escolhe o que gravar é a chamada registrada.
- **Preços de reserva na tabela, os dois como piso:** `openrouter:google/gemini-nano-banana-2.1`
  a US$ 0,0336 (o equivalente da imagem de 1K, 1.120 tokens a US$ 30 por milhão, da ADR 0037) e
  `openrouter:black-forest-labs/flux-3-1-image` a US$ 0,0075 (o menor preço publicado).
- **Uma imagem por chamada, no tamanho e na qualidade padrão do modelo**, com a proporção do
  pedido em `aspect_ratio` quando informada, e `response_format: "b64_json"` explícito.
- **Uma tentativa por chamada**, com o prazo da chamada registrada. Status de erro (inclusive 402
  e 403 de limite) e falha de rede fecham a execução como `provider_error`, só com o status, sem
  ler o corpo da recusa; resposta sem imagem ou fora do formato esperado, como `invalid_output`.
  Em todos, custo desconhecido (`null`).
- **Sem restrição das empresas que atendem o modelo** (campo `provider` do pedido), pela decisão
  da workspace#203.

## Alternativas consideradas

- **`@openrouter/ai-sdk-provider`**, como nos textos: o README não documenta geração de imagem, e
  o `generateImage` do AI SDK não expõe o `usage.cost`, que é o custo que a workspace#203 manda
  gravar.
- **Imagem pelo endpoint de chat** (`/chat/completions` com saída de imagem): a documentação diz
  que os modelos servidos só pelo endpoint de imagens exigem `POST /api/v1/images`, e a proporção
  e o custo ficam mais simples nele.
- **`response_format: "url"`:** obrigaria uma segunda chamada para baixar a imagem e cobra a
  geração mesmo se o motor desistir no meio.
- **Chave própria para imagem no OpenRouter:** mais um segredo para criar e rotacionar, sem
  ganho; o teto de gasto da chave já vale para texto e imagem juntos.
- **Tentar de novo no 402 passageiro** (`Retry-After`): a etapa da produção já tem as tentativas
  dela (platform#1069), e duas camadas de repetição esconderiam o limite.
- **O provedor calcular o preço de tabela:** espalharia a regra de custo por dois lugares e
  mudaria o caminho do Google.

## Consequências

- Com o `usage.cost`, o custo registrado deixa de ser piso: inclui os tokens do pedido e os de
  raciocínio, e o teto por artigo (platform#1071) conta o valor cobrado. Quando ele não vem, o
  preço de reserva fica abaixo do cobrado, sobretudo no Flux, cujo padrão é a qualidade alta.
- O limite de gasto do OpenRouter (crédito da conta e teto da chave) vale para texto e imagem
  juntos: a imagem que o esgota para também os textos, e o contrário. O 402 e o 403 chegam ao
  motor como recusa comum, sem distinção.
- Sem limite de requisições publicado, o primeiro 429 só aparece na rodada real; ele fecha a
  execução como `provider_error` e a etapa tenta de novo.
- Modelo do OpenRouter fora da tabela gera a imagem e, com o `usage.cost`, tem custo registrado
  mesmo assim. Modelo novo entra na tabela por PR, com a fonte e a data.
- Proporção nova no motor exige conferir a lista dos dois modelos: o provedor ajusta em silêncio
  a que não aceita.
- Pedir outro tamanho ou outra qualidade muda o preço: quem acrescentar o campo ao pedido revê os
  preços de reserva.
- O modelo ainda é resolvido no boot, pelo `IMAGE_MODEL`; a escolha pela tela e a leitura a cada
  geração são a platform#1274, a platform#1275 e a platform#1276.
- A qualidade das imagens dos dois modelos não foi avaliada: sai da rodada real.
